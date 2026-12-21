import {
  Badge,
  Box,
  Button,
  Container,
  Flex,
  Heading,
  HStack,
  Stack,
  Text,
  ThemeToggleButton,
} from "@tuke/components";
import { createContext, use } from "react";

export type HealthCheckState = "checking" | "ok" | "degraded" | "offline";

export interface SystemHealthCheckItem {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly status: HealthCheckState;
  readonly statusLabel: string;
  readonly latencyMs?: number | null;
}

export interface SystemHealthContract {
  readonly apiStatus: "checking" | "ok" | "offline";
  readonly isRefreshing: boolean;
  readonly lastCheckedLabel: string | null;
  readonly checks: readonly SystemHealthCheckItem[];
}

export interface SystemHealthActions {
  readonly refresh: () => void;
  readonly navigateToSessions: () => void;
}

export const SystemHealthContext = createContext<SystemHealthContract | null>(
  null,
);
export const SystemHealthActionsContext =
  createContext<SystemHealthActions | null>(null);

export function useSystemHealth(): SystemHealthContract {
  const value = use(SystemHealthContext);
  if (value === null) {
    throw new Error(
      "useSystemHealth must be used inside a <SystemHealthContext> provider",
    );
  }
  return value;
}

export function useSystemHealthActions(): SystemHealthActions {
  const value = use(SystemHealthActionsContext);
  if (value === null) {
    throw new Error(
      "useSystemHealthActions must be used inside a <SystemHealthActionsContext> provider",
    );
  }
  return value;
}

export function badgePaletteFor(
  status: HealthCheckState,
): "green" | "orange" | "red" | "gray" {
  switch (status) {
    case "ok":
      return "green";
    case "degraded":
      return "orange";
    case "offline":
      return "red";
    case "checking":
      return "gray";
  }
}

export function SystemHealthFeature() {
  const { apiStatus, isRefreshing, lastCheckedLabel, checks } =
    useSystemHealth();
  const { refresh, navigateToSessions } = useSystemHealthActions();

  return (
    <Flex direction="column" minH="100dvh" bg="bg">
      <Flex
        as="header"
        px="5"
        py="3"
        align="center"
        justify="space-between"
        gap="3"
        borderBottomWidth="1px"
        borderColor="border"
        bg="bg.subtle"
      >
        <HStack gap="3">
          <Heading
            as="h1"
            size="md"
            fontFamily="editorial"
            fontWeight="600"
            letterSpacing="-0.01em"
          >
            tuke
          </Heading>
          <Text fontSize="xs" color="fg.muted">
            Admin
          </Text>
        </HStack>

        <HStack gap="2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            minH="34px"
            px="3"
            onClick={navigateToSessions}
          >
            Back to sessions
          </Button>
          <ThemeToggleButton />
        </HStack>
      </Flex>

      <Box as="main" flex="1" py="8" px="4">
        <Container maxW="2xl" p="0">
          <Stack gap="6">
            <Flex
              align="center"
              justify="space-between"
              flexWrap="wrap"
              gap="3"
            >
              <Stack gap="1">
                <HStack gap="3" align="center">
                  <Heading
                    as="h2"
                    size="xl"
                    fontFamily="editorial"
                    fontWeight="600"
                  >
                    System health
                  </Heading>
                  <Badge
                    size="md"
                    variant="subtle"
                    colorPalette={badgePaletteFor(apiStatus)}
                  >
                    API: {apiStatus}
                  </Badge>
                </HStack>
                <Text fontSize="sm" color="fg.muted">
                  Live diagnostics for the API server, ParadeDB readiness, and
                  PWA runtime.
                  {lastCheckedLabel ? ` Last checked ${lastCheckedLabel}.` : ""}
                </Text>
              </Stack>

              <Button
                type="button"
                size="sm"
                minH="36px"
                px="3.5"
                colorPalette="ink"
                variant="solid"
                disabled={isRefreshing}
                onClick={refresh}
              >
                {isRefreshing ? "Checking..." : "Refresh status"}
              </Button>
            </Flex>

            <Stack gap="3">
              {checks.map((item) => (
                <Flex
                  key={item.id}
                  p="4"
                  rounded="md"
                  borderWidth="1px"
                  borderColor="border"
                  bg="bg.panel"
                  align="center"
                  justify="space-between"
                  gap="4"
                >
                  <Stack gap="0.5" minW="0">
                    <Text fontSize="sm" fontWeight="600" color="fg">
                      {item.label}
                    </Text>
                    <Text fontSize="xs" color="fg.muted">
                      {item.detail}
                    </Text>
                  </Stack>

                  <HStack gap="2.5" flexShrink={0}>
                    {typeof item.latencyMs === "number" ? (
                      <Text fontSize="xs" color="fg.muted">
                        {item.latencyMs} ms
                      </Text>
                    ) : null}
                    <Badge
                      size="sm"
                      variant="subtle"
                      colorPalette={badgePaletteFor(item.status)}
                    >
                      {item.statusLabel}
                    </Badge>
                  </HStack>
                </Flex>
              ))}
            </Stack>
          </Stack>
        </Container>
      </Box>
    </Flex>
  );
}
