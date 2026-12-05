"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { getSupabaseBrowserClient, isSupabaseConfigured } from "../../lib/supabase";

export default function SignInPanel() {
  const configured = isSupabaseConfigured();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"sign-in" | "request" | "forgot">("sign-in");
  const [deleted, setDeleted] = useState(false);
  // Signing in takes two steps: the email first, then the password. The password box does not exist until the email is in.
  const [step, setStep] = useState<"email" | "password">("email");
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Move the cursor to whichever box the step just made the next one to fill (not on first load).
  const stepChanged = useRef(false);
  useEffect(() => {
    if (!stepChanged.current) { stepChanged.current = true; return; }
    (step === "password" ? passwordRef : emailRef).current?.focus();
  }, [step]);

  useEffect(() => {
    // After deleting an account the app lands here with ?deleted=1.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once on the client
    if (new URLSearchParams(window.location.search).get("deleted") === "1") setDeleted(true);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      if (data.user) window.location.assign("/family-village/home");
    });
  }, []);

  // Google/Apple sign-in was removed at Sam's request (username/password
  // only). Passkeys were never part of that ask -- restored after being
  // dropped along with the OAuth buttons in an earlier pass.
  async function passkey() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true); setMessage("");
    const { error } = await supabase.auth.signInWithPasskey();
    // The browser's own wording ("The request is not allowed by the user agent...") is what comes back when the
    // prompt is dismissed or this device has no passkey for the site; say what to do instead.
    if (error) { setMessage("That passkey sign-in did not go through. If you have not set up a passkey on this device, use your email and password below."); setBusy(false); return; }
    window.location.assign("/family-village/home");
  }

  function changeEmail() {
    setStep("email"); setPassword(""); setMessage("");
  }

  function switchMode(next: "sign-in" | "request" | "forgot") {
    setMode(next); setStep("email"); setPassword(""); setMessage("");
  }

  async function emailSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mode === "sign-in" && step === "email") {
      // Nothing is looked up here: saying whether an address has an account would tell strangers who is a member.
      setStep("password"); setMessage("");
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true);
    if (mode === "forgot") {
      // The answer is the same whether or not the address has an account, so this cannot be used to find out who is a member.
      const { error } = await supabase.functions.invoke("request-password-reset", { body: { email } });
      setBusy(false);
      if (error) { setMessage("We could not send that just now. Try again in a minute, or ask a Village administrator to send you a reset link."); return; }
      setMessage("If that email is on a Family Village account, a link to choose a new password is on its way. It can take a few minutes; check your spam folder too.");
      return;
    }
    if (mode === "request") {
      const { error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: `${window.location.origin}/family-village/home` } });
      setBusy(false);
      if (error) { setMessage("We could not create that account. Try a different password or contact a Village administrator."); return; }
      setMessage("Check your email to verify your address. After that, a Village administrator will connect your family before private information appears.");
      return;
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) { setMessage("We could not sign you in. Check your details or contact a Village administrator."); setBusy(false); return; }
    window.location.assign("/family-village/home");
  }

  const passwordStep = mode === "sign-in" && step === "password";
  const submitLabel = mode === "request" ? "Request family access" : mode === "forgot" ? "Email me a reset link" : passwordStep ? "Sign in" : "Continue";

  return <div className="signin-stack" aria-label="Family Village sign-in">
    {deleted && <p className="admin-form-status" role="status">Your account has been deleted. A confirmation was sent to your email.</p>}
    {mode === "forgot" && <p className="signin-hint">Enter your email and we will send you a link to choose a new password.</p>}
    <form onSubmit={emailSignIn} className="email-signin">
      <label>Email address
        <input ref={emailRef} type="email" name="username" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)}
          readOnly={passwordStep} disabled={!configured || busy} />
      </label>
      {passwordStep && <button type="button" className="mode-switch signin-change" disabled={busy} onClick={changeEmail}>Use a different email</button>}
      {(passwordStep || mode === "request") && <label>Password
        <input ref={passwordRef} type="password" name="password" minLength={8} autoComplete={mode === "request" ? "new-password" : "current-password"} required
          value={password} onChange={(event) => setPassword(event.target.value)} disabled={!configured || busy} />
      </label>}
      <button type="submit" disabled={!configured || busy}>{submitLabel}</button>
    </form>
    {passwordStep && <button className="mode-switch" type="button" disabled={busy} onClick={() => switchMode("forgot")}>Forgot your password?</button>}
    {mode === "sign-in" && <>
      <div className="signin-divider"><span>or</span></div>
      <button type="button" className="passkey-button" disabled={!configured || busy} onClick={passkey}><span>🔐</span> Sign in with a passkey</button>
    </>}
    <button className="mode-switch" type="button" disabled={!configured || busy} onClick={() => switchMode(mode === "sign-in" ? "request" : "sign-in")}>
      {mode === "sign-in" ? "First time here? Request an account" : mode === "forgot" ? "Back to sign in" : "Already approved? Return to sign in"}
    </button>
    <p className="setup-note" role="status">{message || (configured ? "Access is granted by invitation and administrator approval." : "The secure Supabase project connection is required before sign-in can open.")}</p>
  </div>;
}
