import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import { AuthProvider, useAuth } from "./lib/auth";
import { clearCache, prefetch, useApi } from "./lib/api";
import { tr, useT } from "./lib/i18n";
import { onOutboxSent, useOutbox } from "./lib/sync/outbox";
import { readPendingInvite } from "./lib/invite";
import { features } from "./lib/features";
import type { Dashboard } from "./lib/types";
import {
  SkeletonPage,
  TabBar,
  ToastProvider,
  useToast,
  type Tab,
} from "./components/kit";
import { I } from "./components/icons";
import { QuickSearch } from "./components/QuickSearch";
import { Tour } from "./components/Tour";
import { startLiveSync, stopLiveSync } from "./lib/sync/liveSync";
import { useChromeAutoHide } from "./lib/ui/chrome";
import { usePullToRefresh } from "./lib/ui/pull";
import { useEdgeSwipeBack, useTabSwipe } from "./lib/ui/gestures";
import { takeUpdatedFlag } from "./lib/sync/appUpdate";
import { FreshNotice, OfflineAge, useOnline } from "./components/FreshNotice";
import { InfoCard, type CardArt } from "./components/InfoCard";

/* Screens are split per route so each role only downloads what it uses. Each lazy screen keeps its loader, so the
   tab screens can be fetched ahead of the first tap (see usePrefetchTabs). */
type Loader = () => Promise<{ default: ComponentType }>;
type Screen = LazyExoticComponent<ComponentType> & { preload: Loader };
const L = (f: Loader): Screen => Object.assign(lazy(f), { preload: f });
const Welcome = L(() => import("./screens/auth/Welcome"));
const Onboarding = L(() => import("./screens/auth/Onboarding"));
const Join = L(() => import("./screens/auth/Join"));
const ResetPassword = L(() => import("./screens/auth/ResetPassword"));

const OwnerHome = L(() => import("./screens/owner/Home"));
const Rent = L(() => import("./screens/owner/Rent"));
const RentCalendar = L(() => import("./screens/owner/RentCalendar"));
const Round = L(() => import("./screens/owner/Round"));
const Tenants = L(() => import("./screens/owner/Tenants"));
const TenantDetail = L(() => import("./screens/owner/TenantDetail"));
const More = L(() => import("./screens/owner/More"));
const Properties = L(() => import("./screens/owner/Properties"));
const Invites = L(() => import("./screens/owner/Invites"));

const Requests = L(() => import("./screens/shared/Requests"));
const RequestDetail = L(() => import("./screens/shared/RequestDetail"));
const Expenses = L(() => import("./screens/shared/Expenses"));
const Settings = L(() => import("./screens/shared/Settings"));

const TenantHome = L(() => import("./screens/tenant/Home"));
const History = L(() => import("./screens/tenant/History"));
const Profile = L(() => import("./screens/tenant/Profile"));

const Today = L(() => import("./screens/staff/Today"));

/* Rental management, notifications, statements and the QR ecosystem. */
const Settlement = L(() => import("./screens/owner/Settlement"));
const TenantLease = L(() => import("./screens/tenant/Lease"));
const Recurring = L(() => import("./screens/owner/Recurring"));
const Backup = L(() => import("./screens/owner/Backup"));
const Notifications = L(() => import("./screens/shared/Notifications"));
const Outbox = L(() => import("./screens/shared/Outbox"));
const Statements = L(() => import("./screens/tools/Statements"));
const QrCodes = L(() => import("./screens/tools/QrCodes"));
const ScanUnit = L(() => import("./screens/shared/ScanUnit"));
const VerifyReceipt = L(() => import("./screens/public/VerifyReceipt"));
const Legal = lazy(() => import("./screens/public/Legal"));
const WhatsNew = lazy(() => import("./screens/public/WhatsNew"));
const Units = L(() => import("./screens/staff/Units"));
const ScanPayment = L(() => import("./screens/owner/ScanPayment"));

/* Advanced tools: the real screen when its flag is on, otherwise the locked "Coming soon" preview. */
const Receipts = L(() =>
  features.receipts
    ? import("./screens/tools/Documents")
    : import("./screens/tools/locked/Receipts"),
);
const Meters = L(() =>
  features.meterReadings
    ? import("./screens/tools/Meters")
    : import("./screens/tools/locked/Meters"),
);
const Automations = L(() =>
  features.automations
    ? import("./screens/tools/Automations")
    : import("./screens/tools/locked/Automations"),
);
const Reports = L(() =>
  features.reports
    ? import("./screens/tools/Reports")
    : import("./screens/tools/locked/Reports"),
);

function Splash() {
  return (
    <div className="splash" role="status" aria-busy="true">
      <img
        src="/icons/icon.svg"
        alt=""
        className="app-icon"
        width={76}
        height={76}
      />
      <span className="vh">{tr("Loading pOS")}</span>
    </div>
  );
}

function OfflineBar() {
  const t = useT();
  const waiting = useOutbox().length;
  const online = useOnline();
  if (online) return null;
  return (
    <div className="offline" role="status">
      <I.wifiOff /> {t("You're offline")}
      <OfflineAge />
      {waiting > 0 && (
        <>
          {" · "}
          <Link to="/outbox">{t("{n} waiting to sync", { n: waiting })}</Link>
        </>
      )}
    </div>
  );
}

/**
 * Screen readers aren't told when a single-page app changes screen. After each navigation this reads out the new
 * screen's title (Page sets document.title), once the lazy-loaded screen has had a moment to render.
 */
function RouteAnnouncer() {
  const { pathname } = useLocation();
  const [text, setText] = useState("");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const timer = setTimeout(
      () => setText(document.title.replace(/ · pOS$/, "")),
      400,
    );
    return () => clearTimeout(timer);
  }, [pathname]);
  return (
    <div className="vh" role="status" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  );
}

/** "Skip to content" for keyboard and switch users: jumps past the floating buttons to the screen's own content. */
function SkipLink() {
  const t = useT();
  const { pathname } = useLocation();
  // The public receipt check and the legal pages bring their own.
  if (
    pathname.startsWith("/verify") ||
    pathname === "/privacy" ||
    pathname === "/terms"
  )
    return null;
  return (
    <a
      className="skip-link"
      href="#main-content"
      onClick={(e) => {
        const main = document.getElementById("main-content");
        if (!main) return;
        e.preventDefault();
        main.focus();
        main.scrollIntoView({ block: "start" });
      }}
    >
      {t("Skip to content")}
    </a>
  );
}

/** Says so once when the app has just switched to a new version (lib/sync/appUpdate.ts), with a link to what changed. */
function UpdatedToast() {
  const toast = useToast();
  const nav = useNavigate();
  useEffect(() => {
    if (takeUpdatedFlag())
      toast(
        tr("pOS was updated to {v}", { v: `v${__APP_VERSION__}` }),
        "check",
        {
          label: tr("What's new"),
          run: () => nav("/whats-new"),
        },
      );
  }, [toast, nav]);
  return null;
}

/** Tells the person when entries they saved offline have gone out (they may be on another screen by then). */
function OutboxSentToast() {
  const toast = useToast();
  useEffect(() => {
    const off = onOutboxSent((n) =>
      toast(
        n === 1
          ? tr("Your saved entry was sent")
          : tr("{n} saved entries were sent", { n }),
        "cloudUp",
      ),
    );
    return () => {
      off();
    };
  }, [toast]);
  return null;
}

/**
 * Full-screen problems (offline at launch, the app couldn't start, sign-out pending) as an information card, so
 * they look like the rest of the app instead of a bare message. `art` picks the scene; offline always wins.
 */
function FullError({
  message,
  retry,
  title,
  showOfflineHint = true,
  art = "error",
}: {
  message: string;
  retry: () => unknown;
  title?: string;
  showOfflineHint?: boolean;
  art?: CardArt;
}) {
  const offline = useOnline() === false;
  const [busy, setBusy] = useState(false);
  return (
    <main className="full-error">
      <InfoCard
        art={offline ? "offline" : art}
        eyebrow={
          offline ? "Connection" : art === "security" ? "Security" : "pOS"
        }
        title={offline ? "You're offline" : (title ?? "pOS couldn't start")}
        text={
          offline && showOfflineHint
            ? "Connect to the internet to see the latest rent, payments and requests."
            : message
        }
        primary={{
          label: "Try again",
          icon: "refresh",
          busy,
          run: () => {
            setBusy(true);
            void Promise.resolve(retry()).finally(() => setBusy(false));
          },
        }}
      />
    </main>
  );
}

/** Catches render errors and failed lazy-loaded screens (an old tab after a new deploy) instead of showing a blank page. */
class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <FullError
        title="Something went wrong"
        message="pOS hit an unexpected problem. Reloading usually fixes it."
        retry={async () => {
          clearCache();
          if ("serviceWorker" in navigator) {
            await navigator.serviceWorker
              .getRegistrations()
              .then((regs) =>
                Promise.all(regs.map((r) => r.update().catch(() => undefined))),
              )
              .catch(() => undefined);
          }
          window.location.reload();
        }}
        art="warning"
      />
    );
  }
}

/**
 * Fetches the tab screens' code once the first screen has settled and the phone is idle, so switching tabs never
 * shows a loading placeholder. Skipped on Data Saver and 2G; a tap still loads a screen on demand. `intent` loads one
 * screen early when a finger lands on (or a mouse moves over) its tab, together with the API data it shows first, so
 * by the time the finger lifts the next screen usually has both its code and its numbers.
 */
function usePrefetchTabs(
  screens: Record<string, Screen>,
  data: Record<string, string[]> = {},
) {
  useEffect(() => {
    const c = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    if (c?.saveData || /2g/.test(c?.effectiveType ?? "")) return;
    const idle = (cb: () => void) =>
      "requestIdleCallback" in window
        ? requestIdleCallback(cb, { timeout: 4000 })
        : setTimeout(cb, 1200);
    const timer = setTimeout(
      () =>
        idle(() => {
          for (const s of Object.values(screens))
            void s.preload().catch(() => undefined);
        }),
      2500,
    );
    return () => clearTimeout(timer);
  }, [screens]);
  return useCallback(
    (to: string) => {
      void screens[to]?.preload().catch(() => undefined);
      for (const key of data[to] ?? []) prefetch(key);
    },
    [screens, data],
  );
}
const OWNER_SCREENS: Record<string, Screen> = {
  "/": OwnerHome,
  "/rent": Rent,
  "/tenants": Tenants,
  "/requests": Requests,
  "/more": More,
};
const TENANT_SCREENS: Record<string, Screen> = {
  "/": TenantHome,
  "/history": History,
  "/requests": Requests,
  "/profile": Profile,
};
/* The API data each tab screen shows first (the keys its useApi calls use), fetched on tab intent. */
const OWNER_DATA: Record<string, string[]> = {
  "/": ["/api/dashboard"],
  "/rent": ["/api/ledger"],
  "/tenants": ["/api/tenants"],
  "/requests": ["/api/requests"],
  "/more": ["/api/workspace", "/api/backup/status"],
};
const TENANT_DATA: Record<string, string[]> = {
  "/": ["/api/tenant/home"],
  "/history": ["/api/tenant/home"],
  "/requests": ["/api/requests"],
  "/profile": ["/api/tenant/home"],
};
const STAFF_DATA: Record<string, string[]> = {
  "/": ["/api/requests"],
  "/requests": ["/api/requests"],
  "/units": ["/api/workspace"],
  "/meters": ["/api/meters"],
  "/expenses": ["/api/expenses"],
};
const STAFF_SCREENS: Record<string, Screen> = {
  "/": Today,
  "/requests": Requests,
  "/units": Units,
  ...(features.meterReadings ? { "/meters": Meters } : {}),
  "/expenses": Expenses,
};

function ownerTabs(d?: Dashboard): Tab[] {
  return [
    { to: "/", label: "Home", icon: "home", end: true },
    { to: "/rent", label: "Rent", icon: "rupee", badge: d?.awaiting?.length },
    { to: "/tenants", label: "Tenants", icon: "people" },
    {
      to: "/requests",
      label: "Requests",
      icon: "wrench",
      badge: d?.openRequestCount,
    },
    { to: "/more", label: "More", icon: "more" },
  ];
}
const TENANT_TABS: Tab[] = [
  { to: "/", label: "Home", icon: "home", end: true },
  { to: "/history", label: "History", icon: "clock" },
  { to: "/requests", label: "Requests", icon: "wrench" },
  { to: "/profile", label: "Profile", icon: "person" },
];
const STAFF_TABS: Tab[] = [
  { to: "/", label: "Today", icon: "home", end: true },
  { to: "/requests", label: "Requests", icon: "wrench" },
  { to: "/units", label: "Units", icon: "building" },
  ...(features.meterReadings
    ? [{ to: "/meters", label: "Meters", icon: "gauge" } as Tab]
    : []),
  { to: "/expenses", label: "Expenses", icon: "wallet" },
];

/** Tablets and computers show the tab bar as a side rail (styles/wide.css). Keep in step with RAIL_QUERY there. */
const RAIL_QUERY = "(min-width: 768px) and (min-height: 500px)";
function subscribeRail(cb: () => void) {
  const mq = window.matchMedia(RAIL_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
/** On a side rail the navigation stays on every screen, detail screens included: there is room for it. */
function useRail() {
  return useSyncExternalStore(
    subscribeRail,
    () => window.matchMedia(RAIL_QUERY).matches,
    () => false,
  );
}

/** Hides the tab bar on pushed detail screens, like iOS. */
function useShowTabs() {
  const { pathname } = useLocation();
  return (
    !/^\/(requests|tenants)\/\d+/.test(pathname) &&
    !/^\/(join|settings|notifications|outbox|u|verify|lease|statements|scan|collect)(\/|$)/.test(
      pathname,
    ) &&
    !/^\/more\/(recurring|backup|statements|qr)/.test(pathname)
  );
}

/**
 * What every signed-in role shares: live sync (lib/sync/liveSync.ts), the tab bar that tucks away while scrolling
 * down, and pull to refresh on the tab screens (lib/ui/pull.ts). Returns whether the tab bar shows.
 */
function useSignedInShell() {
  useEffect(() => {
    startLiveSync();
    return stopLiveSync;
  }, []);
  useChromeAutoHide();
  const show = useShowTabs();
  usePullToRefresh(show);
  useEdgeSwipeBack();
  return show;
}

/** Swiping sideways on a tab screen moves to the neighbouring tab (lib/ui/gestures.ts). */
function useTabGestures(show: boolean, tabs: Tab[]) {
  const { pathname } = useLocation();
  const nav = useNavigate();
  const paths = tabs.map((t) => t.to);
  const go = useCallback((to: string) => nav(to), [nav]);
  useTabSwipe(show, paths, paths.indexOf(pathname), go);
}

function OwnerApp() {
  const { data } = useApi<Dashboard>("/api/dashboard");
  const show = useSignedInShell();
  const rail = useRail();
  const intent = usePrefetchTabs(OWNER_SCREENS, OWNER_DATA);
  const tabs = ownerTabs(data);
  useTabGestures(show, tabs);
  return (
    <>
      <Suspense fallback={<SkeletonPage />}>
        <Routes>
          <Route path="/" element={<OwnerHome />} />
          <Route path="/rent" element={<Rent />} />
          <Route path="/rent/calendar" element={<RentCalendar />} />
          <Route path="/scan" element={<ScanPayment />} />
          <Route path="/collect" element={<Round />} />
          <Route path="/tenants" element={<Tenants />} />
          <Route path="/tenants/:id" element={<TenantDetail />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="/requests/:id" element={<RequestDetail />} />
          <Route path="/more" element={<More />} />
          <Route path="/more/properties" element={<Properties />} />
          <Route path="/more/expenses" element={<Expenses />} />
          <Route path="/more/invites" element={<Invites />} />
          <Route path="/more/receipts" element={<Receipts />} />
          <Route path="/more/meters" element={<Meters />} />
          <Route path="/more/automations" element={<Automations />} />
          <Route path="/more/reports" element={<Reports />} />
          <Route path="/tenants/:id/settlement" element={<Settlement />} />
          <Route path="/more/recurring" element={<Recurring />} />
          <Route path="/more/backup" element={<Backup />} />
          <Route path="/more/statements" element={<Statements />} />
          <Route path="/more/qr" element={<QrCodes />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/outbox" element={<Outbox />} />
          <Route path="/u/:code" element={<ScanUnit />} />
          <Route path="/verify" element={<VerifyReceipt />} />
          <Route path="/verify/:code" element={<VerifyReceipt />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/join/:token" element={<Join />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      {(show || rail) && <TabBar tabs={tabs} onIntent={intent} />}
      <QuickSearch />
      <Tour role="owner" />
    </>
  );
}

function TenantApp() {
  const show = useSignedInShell();
  const rail = useRail();
  const intent = usePrefetchTabs(TENANT_SCREENS, TENANT_DATA);
  useTabGestures(show, TENANT_TABS);
  return (
    <>
      <Suspense fallback={<SkeletonPage />}>
        <Routes>
          <Route path="/" element={<TenantHome />} />
          <Route path="/scan" element={<ScanPayment />} />
          <Route path="/history" element={<History />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="/requests/:id" element={<RequestDetail />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/lease" element={<TenantLease />} />
          <Route path="/statements" element={<Statements />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/outbox" element={<Outbox />} />
          <Route path="/u/:code" element={<ScanUnit />} />
          <Route path="/verify" element={<VerifyReceipt />} />
          <Route path="/verify/:code" element={<VerifyReceipt />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/join/:token" element={<Join />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      {(show || rail) && <TabBar tabs={TENANT_TABS} onIntent={intent} />}
      <QuickSearch />
      <Tour role="tenant" />
    </>
  );
}

function StaffApp() {
  const show = useSignedInShell();
  const rail = useRail();
  const intent = usePrefetchTabs(STAFF_SCREENS, STAFF_DATA);
  useTabGestures(show, STAFF_TABS);
  return (
    <>
      <Suspense fallback={<SkeletonPage />}>
        <Routes>
          <Route path="/" element={<Today />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="/requests/:id" element={<RequestDetail />} />
          <Route path="/units" element={<Units />} />
          <Route path="/tenants/:id" element={<TenantDetail />} />
          {features.meterReadings && (
            <Route path="/meters" element={<Meters />} />
          )}
          <Route path="/expenses" element={<Expenses />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/outbox" element={<Outbox />} />
          <Route path="/u/:code" element={<ScanUnit />} />
          <Route path="/verify" element={<VerifyReceipt />} />
          <Route path="/verify/:code" element={<VerifyReceipt />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/join/:token" element={<Join />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      {(show || rail) && <TabBar tabs={STAFF_TABS} onIntent={intent} />}
      <QuickSearch />
      <Tour role="staff" />
    </>
  );
}

function Gate() {
  const { status, me, error, recovery, refresh } = useAuth();
  const { pathname } = useLocation();
  // Privacy policy and terms open the same way for everyone, before (and whatever) the sign-in state.
  const legal = pathname === "/privacy" || pathname === "/terms";
  if (legal)
    return (
      <Suspense fallback={<Splash />}>
        <Legal kind={pathname === "/privacy" ? "privacy" : "terms"} />
      </Suspense>
    );
  // App updates are public too: they need no account data.
  if (pathname === "/whats-new")
    return (
      <Suspense fallback={<Splash />}>
        <WhatsNew />
      </Suspense>
    );
  if (status === "loading") return <Splash />;
  if (status === "signOutPending")
    return (
      <FullError
        art="security"
        title="Finishing sign-out"
        message="Sign-out is pending. Connect and try again to finish signing out."
        retry={refresh}
        showOfflineHint={false}
      />
    );
  if (status === "error") return <FullError message={error} retry={refresh} />;
  if (recovery)
    return (
      <Suspense fallback={<Splash />}>
        <ResetPassword />
      </Suspense>
    );

  // An invitee who signed in elsewhere (Google redirect, email confirmation) resumes their invite.
  const pending = readPendingInvite();
  if (status !== "ready" && pending && !pathname.startsWith("/join/"))
    return <Navigate to={`/join/${pending.token}`} replace />;

  if (status === "signedOut" || status === "setup") {
    return (
      <Suspense fallback={<Splash />}>
        <Routes>
          <Route path="/join/:token" element={<Join />} />
          <Route path="/verify" element={<VerifyReceipt />} />
          <Route path="/verify/:code" element={<VerifyReceipt />} />
          <Route path="/u/:code" element={<ScanUnit />} />
          <Route
            path="*"
            element={status === "signedOut" ? <Welcome /> : <Onboarding />}
          />
        </Routes>
      </Suspense>
    );
  }
  const role = me?.profile?.role;
  if (role === "tenant") return <TenantApp />;
  if (role === "staff") return <StaffApp />;
  return <OwnerApp />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <div className="app">
            <SkipLink />
            <RouteAnnouncer />
            <OfflineBar />
            <FreshNotice />
            <OutboxSentToast />
            <UpdatedToast />
            <ErrorBoundary>
              <Gate />
            </ErrorBoundary>
          </div>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
