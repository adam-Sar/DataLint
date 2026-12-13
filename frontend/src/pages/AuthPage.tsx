import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useAuthMutations } from "@/api/hooks";
import { DataLintLogo } from "@/components/brand/DataLintLogo";
import { AnimatedTraySprite } from "@/components/common/AnimatedTraySprite";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type AuthMode = "login" | "register";

export default function AuthPage() {
  const navigate = useNavigate();
  const { login, register } = useAuthMutations();
  const [mode, setMode] = useState<AuthMode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const activeMutation = mode === "login" ? login : register;
  const canSubmit =
    email.trim().length > 0 &&
    password.length >= (mode === "register" ? 8 : 1) &&
    (mode === "login" || name.trim().length > 0) &&
    !activeMutation.isPending;

  const switchMode = (next: AuthMode) => {
    setMode(next);
    login.reset();
    register.reset();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (mode === "login") {
      await login.mutateAsync({ email: email.trim(), password });
    } else {
      await register.mutateAsync({
        email: email.trim(),
        name: name.trim(),
        password,
      });
    }
    navigate("/datasets", { replace: true });
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-[420px] lg:max-w-[880px] grid grid-cols-1 lg:grid-cols-12 items-center gap-8 lg:gap-12">
        <div className="lg:col-span-6 flex flex-col items-center lg:items-start text-center lg:text-left space-y-4">
          <DataLintLogo />
          <div className="py-1 flex justify-center lg:justify-start">
            <AnimatedTraySprite scale={2} className="hidden sm:block" />
            <AnimatedTraySprite scale={1} className="sm:hidden" />
          </div>
          <div className="space-y-1.5 max-w-sm">
            <h1 className="text-[20px] font-medium tracking-[-0.015em] text-[var(--text-primary)] leading-snug">
              Data reliability workbench
            </h1>
            <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
              Sign in to profile tabular datasets, inspect quality findings, and validate fixes before applying changes.
            </p>
          </div>
        </div>

        <div className="lg:col-span-6 w-full max-w-[420px] mx-auto rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-xs space-y-5">
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="grid grid-cols-2 rounded-[var(--radius-control)] bg-[var(--bg-raised)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              onClick={() => switchMode("login")}
              className={cn(
                "h-8 rounded-[var(--radius-tag)] text-[13px] font-medium transition-colors cursor-pointer",
                mode === "login"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
              )}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              onClick={() => switchMode("register")}
              className={cn(
                "h-8 rounded-[var(--radius-tag)] text-[13px] font-medium transition-colors cursor-pointer",
                mode === "register"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
              )}
            >
              Create account
            </button>
          </div>

          {activeMutation.isError && (
            <ErrorBanner
              error={activeMutation.error}
              title={mode === "login" ? "Sign in failed" : "Registration failed"}
            />
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-name"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Name
                </label>
                <Input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  placeholder="Ada Lovelace"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="auth-email"
                className="block text-[13px] font-medium text-[var(--text-primary)]"
              >
                Email
              </label>
              <Input
                id="auth-email"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="auth-password"
                className="block text-[13px] font-medium text-[var(--text-primary)]"
              >
                Password
              </label>
              <Input
                id="auth-password"
                type="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                placeholder={mode === "register" ? "At least 8 characters" : "Enter password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={mode === "register" ? 8 : 1}
                required
              />
            </div>

            <Button type="submit" className="w-full" disabled={!canSubmit}>
              {activeMutation.isPending
                ? mode === "login"
                  ? "Signing in..."
                  : "Creating account..."
                : mode === "login"
                  ? "Sign in"
                  : "Create account"}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}
