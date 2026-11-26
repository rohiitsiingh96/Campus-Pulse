import React, { useState } from "react";
import { LockKeyhole, X } from "lucide-react";
import { motion } from "framer-motion";
import type { AuthRole, AuthUser } from "../types";

interface StaffLoginModalProps {
  role: AuthRole;
  onClose: () => void;
  onAuthenticated: (user: AuthUser) => void;
}

export const StaffLoginModal: React.FC<StaffLoginModalProps> = ({ role, onClose, onAuthenticated }) => {
  const [id, setId] = useState(role === "admin" ? "admin" : "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");

    if (role === "club" && (!/^CUP\d{3}$/i.test(id) || !/^\d{6}$/.test(password))) {
      setError("Enter a club ID in CUP123 format and a six-digit password.");
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role, id, password }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || "Unable to sign in.");
        return;
      }
      onAuthenticated(data.user as AuthUser);
    } catch (loginError) {
      console.error("Sign-in request failed:", loginError);
      setError("Could not reach the server. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close sign-in"
        onClick={onClose}
        className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="relative w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="mb-6 flex items-start justify-between">
          <div>
            <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-cu-red-light text-cu-red dark:bg-red-900/20">
              <LockKeyhole className="h-5 w-5" />
            </div>
            <h2 className="text-xl font-black text-slate-900 dark:text-white">
              {role === "admin" ? "Admin Login" : "Club Login"}
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Sign in to manage campus posts.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="h-5 w-5 text-slate-500" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              {role === "admin" ? "Admin ID" : "Club ID"}
            </span>
            <input
              required
              autoComplete="username"
              maxLength={role === "club" ? 6 : 64}
              value={id}
              onChange={event => setId(role === "club" ? event.target.value.toUpperCase() : event.target.value)}
              placeholder={role === "admin" ? "Admin ID" : "CUP123"}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none focus:border-cu-red dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </label>

          <label className="block space-y-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Password</span>
            <input
              required
              type="password"
              autoComplete="current-password"
              inputMode={role === "club" ? "numeric" : undefined}
              maxLength={role === "club" ? 6 : 128}
              value={password}
              onChange={event => setPassword(event.target.value)}
              placeholder={role === "club" ? "6 digits" : "Password"}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none focus:border-cu-red dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </label>

          {error && <p role="alert" className="text-sm font-semibold text-red-600">{error}</p>}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded-xl bg-cu-red px-4 py-3 font-bold text-white transition hover:opacity-90 disabled:opacity-60"
          >
            {isSubmitting ? "Signing in..." : "Sign in"}
          </button>
        </form>
      </motion.div>
    </div>
  );
};
