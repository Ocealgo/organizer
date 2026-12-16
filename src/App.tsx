import { useState, useEffect, ReactNode } from "react";
import { signOut } from "firebase/auth";
import { auth } from "./firebase";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { isManagement, isFieldStaff, isOfficeStaff, accountTag } from "./auth/permissions";
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { ToastHost } from "./components/Toast";
import LoginPage from "./pages/auth/LoginPage";
import SignupPage from "./pages/auth/SignupPage";
import ForgotPasswordPage from "./pages/auth/ForgotPasswordPage";
import AddPhoneGate from "./pages/auth/AddPhoneGate";
import ChangePasswordGate from "./pages/auth/ChangePasswordGate";
import ProfilePage from "./pages/profile/ProfilePage";
import SalesView from "./pages/sales/SalesView";
import AdminDashboard from "./pages/admin/AdminDashboard";
import WorkView from "./pages/staff/WorkView";
import { AppShell } from "./components/AppShell";
import ListenerErrors from "./components/ListenerErrors";
import InstallHint from "./components/InstallHint";
import LocationGate from "./components/LocationGate";
import UpdatePrompt from "./components/UpdatePrompt";
import { Eyebrow, GhostButton, Segmented } from "./components/ui";

// Nothing is auto-seeded any more.
//
// There used to be a seedDefaultProducts() here that recreated "Baby Wet Wipes"
// whenever it was absent, on every admin app load. It meant a deleted product
// silently reappeared on the next refresh — the delete worked, the seed undid
// it. A convenience that fires forever to handle a first-run case once, and
// quietly resurrects data somebody deliberately removed, is not worth having.
// Products are added from the Products screen.

/**
 * Whether an account with no verified mobile number is stopped before the app.
 *
 * Off. Two reasons, and the second is the one that matters.
 *
 * A gate needs a door. Verification depends on an SMS arriving, and while that
 * is unreliable this stops being "add your number" and becomes "you cannot
 * work today" — for every rep at once, which is a far worse outage than the
 * problem it was added to solve.
 *
 * And it is no longer carrying much. It existed because a verified number was
 * the only dependable way back into a locked-out account; a manager can now
 * reset a password directly, so recovery does not rest on the number any more.
 *
 * Signup still asks for a number and the Account screen still takes one — this
 * only decides whether anyone is *stopped*. Turn back on when a code reliably
 * arrives and there is a reason to insist.
 */
const REQUIRE_VERIFIED_PHONE = false

function AppContent() {
  const { firebaseUser, appUser, loading } = useAuth();
  const { t } = useTheme();
  const [authScreen, setAuthScreen] = useState<"login" | "signup" | "forgot">("login");
  const [authNotice, setAuthNotice] = useState<string>("");

  const [showProfile, setShowProfile] = useState(false);

  // A sales manager is both a supervisor and somebody who works a territory:
  // they meet distributors, sit in on calls, and cover outlets themselves. So
  // they get both screens and choose, rather than the app deciding they are
  // one thing. Everybody else has exactly one answer and never sees this.
  // Their own day comes first: most mornings start in the field.
  const [managerMode, setManagerMode] = useState<"team" | "field">("field");

  // Which screen is open belongs to a person, not to the tab.
  //
  // This component survives a sign-out — the session changes underneath it
  // rather than remounting it — so without this, signing out of an admin
  // account and into a rep's leaves the rep looking at the Account screen the
  // admin had open. The rules refuse them the data, so it renders empty, but
  // an empty screen they should never see is still a screen they should never
  // see, and it is the kind of thing that looks like a leak long before
  // anybody works out that it is not one.
  useEffect(() => {
    setShowProfile(false);
    setManagerMode("field");
  }, [firebaseUser?.uid]);

  if (loading)
    return (
      <div
        style={{
          minHeight: "var(--oc-screen)",
          background: t.bg,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <div style={{ color: t.text2, fontSize: 14, fontWeight: 400 }}>
          Loading Ocealgo
        </div>
      </div>
    );

  // Signup and password reset both sign the account in partway through — the
  // one to attach a phone number, the other to change the password. Gating
  // those screens on "nobody is signed in" would therefore pull them out from
  // under the person using them at the exact moment they were working. They
  // are gated on the flow being open instead, and each closes its own flow.
  if (authScreen === "signup")
    return <SignupPage onSwitch={() => setAuthScreen("login")} />;

  if (authScreen === "forgot")
    return (
      <ForgotPasswordPage
        onDone={(message) => {
          setAuthNotice(message ?? "");
          setAuthScreen("login");
        }}
      />
    );

  // Offered before signing in as well as after. Somebody who has just been
  // sent the link is looking at this screen, and it is the moment they are
  // most likely to want it on their home screen — the hint used to live
  // inside the signed-in shell, so a new person never saw it at all.
  if (!firebaseUser || !appUser)
    return (
      <div style={{ minHeight: "var(--oc-screen)", background: t.bg }}>
        <div className="oc-page" style={{ paddingTop: 16 }}><InstallHint /></div>
        <LoginPage
          onSwitch={() => setAuthScreen("signup")}
          onForgot={() => { setAuthNotice(""); setAuthScreen("forgot"); }}
          notice={authNotice}
        />
      </div>
    );

  const status = appUser.status;
  if (status === "pending" || status === "rejected" || status === "deactivated")
    return (
      <div
        style={{
          minHeight: "var(--oc-screen)",
          background: t.bg,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "40px 24px",
        }}
      >
        <div style={{ width: "100%", maxWidth: 340, margin: "0 auto" }}>
          <div style={{ marginBottom: 6 }}>
            <Eyebrow>
              {status === "pending" ? "Not approved yet" : "No access"}
            </Eyebrow>
          </div>
          <h1
            style={{
              fontSize: 22,
              fontWeight: 500,
              color: t.text,
              margin: 0,
              lineHeight: 1.3,
            }}
          >
            {status === "pending"
              ? "Waiting for approval"
              : status === "deactivated"
                ? "Your account was switched off"
                : "Your request was turned down"}
          </h1>
          <div
            style={{
              fontSize: 14,
              fontWeight: 400,
              color: t.text3,
              lineHeight: 1.6,
              marginTop: 8,
              marginBottom: 28,
            }}
          >
            {status === "pending"
              ? "An admin has to approve your account before you can use the dashboard. You will not need to sign up again — just sign in once they have."
              : status === "deactivated"
                ? "Someone on the admin team switched this account off. Talk to them if that was not expected."
                : "An admin turned down the request for access. Talk to them if you think that was a mistake."}
          </div>
          <GhostButton onClick={() => signOut(auth)}>Sign out</GhostButton>
        </div>
      </div>
    );

  // A password somebody else chose and read out loud comes first, ahead even
  // of the number gate. Until it is replaced, two people know it.
  if (appUser.mustChangePassword)
    return (
      <ChangePasswordGate
        uid={appUser.uid}
        name={appUser.name}
        byName={appUser.passwordResetByName}
      />
    );

  // Where "every account has a number" would be enforced, if it were. See
  // REQUIRE_VERIFIED_PHONE above for why it is not, and what to weigh before
  // switching it back on.
  //
  // super_admin stays exempt regardless. If the phone provider is
  // misconfigured, the region policy is wrong, or billing lapses, this screen
  // has no way past it — and locking out the one account that can fix any of
  // those turns a small outage into an unrecoverable one.
  if (REQUIRE_VERIFIED_PHONE && !firebaseUser.phoneNumber && appUser.role !== "super_admin")
    return <AddPhoneGate name={appUser.name} />;

  // sales_manager lands on the AdminDashboard too — what they actually see
  // inside it is decided per-permission, not per-role.
  const management = isManagement(appUser);
  // Two staff dashboards: Field staff get the field app, Office staff the
  // work screen. Retired roles (online sales, marketing) count as Office.
  const isSales = isFieldStaff(appUser);
  const isOffice = isOfficeStaff(appUser);
  const isManagerInField =
    appUser.role === "sales_manager" && managerMode === "field";

  // Everybody whose day is located: sales punch in and visit shops, and a
  // manager logs their own days too. Asked on each opening, skippable — see
  // LocationGate for why it is a request and never a lock.
  const locatesTheirDay = isSales || appUser.role === "sales_manager";

  return (
    <LocationGateIf when={locatesTheirDay}>
    <div style={{ background: t.bg, minHeight: "var(--oc-screen)" }}>
      <AppShell
        onAccount={() => setShowProfile((v) => !v)}
        onSignOut={() => signOut(auth)}
        onLeaveOverlay={() => setShowProfile(false)}
        overlayOpen={showProfile}
      >
        {/* Every screen below is written phone-first. This is the only place the
            wide-screen case is handled: one centred column instead of a phone
            layout stretched across a monitor. */}
        <div className="oc-page oc-main">
          {/* Offered once, above whatever screen they landed on, and never again
              after it is waved away. */}
          <InstallHint />
          {showProfile && (
            <ProfilePage onBack={() => setShowProfile(false)} />
          )}
          {/* The home stays mounted under Account, hidden, so closing Account
              lands back exactly where you were — and its tabs stay on the bar. */}
          <div style={{ display: showProfile ? "none" : undefined }}>
            {appUser.role === "sales_manager" && (
              <ManagerModeSwitch value={managerMode} onChange={setManagerMode} />
            )}
            {(isSales || isManagerInField) && <SalesView name={appUser.name} />}
            {isOffice && <WorkView />}
            {management && !isManagerInField && <AdminDashboard />}
          </div>
        </div>
      </AppShell>
    </div>
    </LocationGateIf>
  );
}

/** The location ask for those who need it; everyone else goes straight in. */
function LocationGateIf({ when, children }: { when: boolean; children: ReactNode }) {
  return when ? <LocationGate>{children}</LocationGate> : <>{children}</>;
}

/**
 * The two halves of a sales manager's job.
 *
 * Deliberately at the top of the page rather than in the header menu: this is
 * a change of what you are doing, not a setting, and somebody who punched in
 * this morning needs to see at a glance which half they are looking at.
 */
function ManagerModeSwitch({
  value,
  onChange,
}: {
  value: "team" | "field";
  onChange: (v: "team" | "field") => void;
}) {
  return (
    <div style={{ padding: "16px 20px 0", maxWidth: 420 }}>
      <Segmented
        options={[
          { id: "team", label: "Your team" },
          { id: "field", label: "Your day" },
        ] as const}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}

function AppWithTheme() {
  const { firebaseUser, appUser } = useAuth();
  return (
    <ThemeProvider userId={appUser?.uid || firebaseUser?.uid}>
      <AppContent />
      {/* Mounted once, outside the route switch, so a listener that fails on
          any screen is reported. Renders nothing unless a super admin is
          signed in and something has actually failed. */}
      <ListenerErrors />
      {/* Outside the route switch: a release can land on any screen, and the
          offer to take it should survive moving between them. */}
      <UpdatePrompt />
      {/* Saving… / Saved messages, raised from any screen. */}
      <ToastHost />
    </ThemeProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppWithTheme />
    </AuthProvider>
  );
}
