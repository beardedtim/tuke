import {
  ChakraProvider,
  createSystem,
  defaultConfig,
  defineConfig,
} from "@chakra-ui/react";
import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";
import { Toaster } from "../toaster/Toaster";
import themeTokens from "./theme-tokens.json" with { type: "json" };

const tukeSystem = createSystem(defaultConfig, defineConfig(themeTokens));

export interface TukeStyleProviderProps {
  readonly children: ReactNode;
}

export function TukeStyleProvider({ children }: TukeStyleProviderProps) {
  return (
    <ChakraProvider value={tukeSystem}>
      <ThemeProvider attribute="class" disableTransitionOnChange>
        {children}
        <Toaster />
      </ThemeProvider>
    </ChakraProvider>
  );
}
