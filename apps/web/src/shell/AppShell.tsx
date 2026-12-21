import type { ReactNode } from "react";
import { PwaUpdatePrompt } from "../pwa-update-prompt";

export interface AppShellProps {
  readonly children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  return (
    <>
      <PwaUpdatePrompt />
      {children}
    </>
  );
}
