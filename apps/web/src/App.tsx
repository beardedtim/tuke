import {
  Box,
  Button,
  Container,
  Heading,
  Stack,
  Text,
  useTheme,
} from "@tuke/components";
import { useEffect, useState } from "react";
import { ApiClient, type ApiRuntime } from "./api";
import { PwaUpdatePrompt } from "./pwa-update-prompt";

type ApiStatus = "checking" | "ok" | "offline";

export interface AppProps {
  readonly runtime: ApiRuntime;
}

export function App({ runtime }: AppProps) {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");

  useEffect(() => {
    const controller = new AbortController();
    runtime
      .runPromise(
        ApiClient.use((client) => client.healthy()),
        {
          signal: controller.signal,
        },
      )
      .then(
        (res) => {
          setApiStatus(res.status);
        },
        () => {
          if (!controller.signal.aborted) {
            setApiStatus("offline");
          }
        },
      );
    return () => {
      controller.abort();
    };
  }, [runtime]);

  return (
    <Box as="main" minH="100vh" display="flex" alignItems="center">
      <PwaUpdatePrompt />
      <Container maxW="lg">
        <Stack gap="4" align="flex-start">
          <Heading as="h1" size="2xl">
            tuke
          </Heading>
          <Text color="fg.muted">Your personal goal assistant.</Text>
          <Text fontSize="sm" color="fg.muted">
            API: {apiStatus}
          </Text>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setTheme(isDark ? "light" : "dark")}
          >
            {isDark ? "Light mode" : "Dark mode"}
          </Button>
        </Stack>
      </Container>
    </Box>
  );
}
