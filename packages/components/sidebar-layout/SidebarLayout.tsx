import {
  Box,
  Button,
  Drawer,
  Flex,
  Heading,
  HStack,
  Portal,
} from "@chakra-ui/react";
import { type ReactNode, useEffect, useState } from "react";
import { CloseGlyph, PlusGlyph, SidebarGlyph } from "../icons/Icons";
import { ThemeToggleButton } from "../theme-toggle/ThemeToggleButton";

export interface SidebarNavItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly isActive: boolean;
  readonly onSelect: () => void;
}

export interface SidebarPrimaryButtonProps {
  readonly label: string;
  readonly disabled?: boolean | undefined;
  readonly onClick: () => void;
}

export function SidebarPrimaryButton({
  label,
  disabled = false,
  onClick,
}: SidebarPrimaryButtonProps) {
  return (
    <Box px="3" pt="2">
      <Button
        type="button"
        w="full"
        minH="38px"
        justifyContent="flex-start"
        gap="2"
        colorPalette="ink"
        variant="solid"
        disabled={disabled}
        onClick={onClick}
      >
        <PlusGlyph size={16} />
        {label}
      </Button>
    </Box>
  );
}

export interface SidebarItemButtonProps {
  readonly isActive: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}

export function SidebarItemButton({
  isActive,
  onClick,
  children,
}: SidebarItemButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      w="full"
      h="auto"
      minH="52px"
      py="2.5"
      px="3"
      textAlign="left"
      justifyContent="flex-start"
      alignItems="flex-start"
      whiteSpace="normal"
      rounded="md"
      bg={isActive ? "ink.subtle" : "transparent"}
      color={isActive ? "ink.fg" : "fg"}
      borderWidth="1px"
      borderColor={isActive ? "ink.emphasized" : "transparent"}
      _hover={{
        bg: isActive ? "ink.subtle" : "bg.muted",
      }}
      aria-current={isActive ? "true" : undefined}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export function useIsDesktopViewport(): boolean {
  const [isDesktop, setIsDesktop] = useState(
    () => window.matchMedia("(min-width: 1024px)").matches,
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mediaQuery.matches);
    update();
    mediaQuery.addEventListener("change", update);
    return () => {
      mediaQuery.removeEventListener("change", update);
    };
  }, []);

  return isDesktop;
}

interface BrandStatusBarProps {
  readonly brandTitle: string;
  readonly leadingAction?: ReactNode;
}

function BrandStatusBar({ brandTitle, leadingAction }: BrandStatusBarProps) {
  return (
    <Flex
      as="header"
      px="3.5"
      py="3"
      align="center"
      justify="space-between"
      gap="2"
      borderBottomWidth="1px"
      borderColor="border.subtle"
      bg="bg.subtle"
    >
      <HStack gap="2.5" minW="0">
        {leadingAction}
        <Heading
          as="h1"
          size="md"
          fontFamily="editorial"
          fontWeight="600"
          letterSpacing="-0.01em"
        >
          {brandTitle}
        </Heading>
      </HStack>

      <ThemeToggleButton />
    </Flex>
  );
}

export interface SidebarLayoutProps {
  readonly brandTitle?: string;
  readonly navItems?: readonly SidebarNavItem[];
  readonly navAriaLabel?: string;
  readonly sidebarContent: ReactNode;
  readonly footerLabel?: string;
  readonly onFooterAction?: () => void;
  readonly mobileTriggerLabel: string;
  readonly mobileDrawerTitle: string;
  readonly mobileCloseLabel: string;
  readonly mobileSidebarOpen?: boolean;
  readonly onMobileSidebarOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
  readonly asideContent?: ReactNode;
  readonly isAsideOpen?: boolean;
  readonly onAsideOpenChange?: (open: boolean) => void;
  readonly asideTitle?: string;
}

export function SidebarLayout({
  brandTitle = "tuke",
  navItems,
  navAriaLabel = "Primary navigation",
  sidebarContent,
  footerLabel,
  onFooterAction,
  mobileTriggerLabel,
  mobileDrawerTitle,
  mobileCloseLabel,
  mobileSidebarOpen,
  onMobileSidebarOpenChange,
  children,
  asideContent,
  isAsideOpen = false,
  onAsideOpenChange,
  asideTitle = "Details",
}: SidebarLayoutProps) {
  const isDesktop = useIsDesktopViewport();
  const [internalSidebarOpen, setInternalSidebarOpen] = useState(false);

  const effectiveSidebarOpen = mobileSidebarOpen ?? internalSidebarOpen;
  const setSidebarOpen = (open: boolean) => {
    setInternalSidebarOpen(open);
    onMobileSidebarOpenChange?.(open);
  };

  const navSwitch =
    navItems && navItems.length > 0 ? (
      <Box as="nav" aria-label={navAriaLabel} px="3" pt="2.5" pb="1">
        <HStack
          gap="1"
          p="1"
          rounded="md"
          bg="bg.muted"
          borderWidth="1px"
          borderColor="border.subtle"
        >
          {navItems.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              flex="1"
              minH="34px"
              px="2.5"
              gap="1.5"
              rounded="sm"
              variant={item.isActive ? "subtle" : "ghost"}
              colorPalette={item.isActive ? "ink" : "gray"}
              bg={item.isActive ? "bg.panel" : "transparent"}
              color={item.isActive ? "fg" : "fg.muted"}
              fontWeight={item.isActive ? "600" : "500"}
              boxShadow={item.isActive ? "xs" : "none"}
              aria-current={item.isActive ? "page" : undefined}
              _hover={{
                bg: item.isActive ? "bg.panel" : "bg.subtle",
                color: "fg",
              }}
              onClick={() => {
                setSidebarOpen(false);
                item.onSelect();
              }}
            >
              {item.icon}
              {item.label}
            </Button>
          ))}
        </HStack>
      </Box>
    ) : null;

  const footerBar =
    footerLabel && onFooterAction ? (
      <Box
        px="3"
        py="2.5"
        borderTopWidth="1px"
        borderColor="border.subtle"
        bg="bg.subtle"
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          w="full"
          minH="34px"
          justifyContent="flex-start"
          color="fg.muted"
          onClick={() => {
            setSidebarOpen(false);
            onFooterAction();
          }}
        >
          {footerLabel}
        </Button>
      </Box>
    ) : null;

  if (isDesktop) {
    return (
      <Flex h="100dvh" w="full" overflow="hidden" bg="bg">
        <Flex
          w="276px"
          flexShrink={0}
          direction="column"
          borderInlineEndWidth="1px"
          borderColor="border"
          bg="bg.subtle"
        >
          <BrandStatusBar brandTitle={brandTitle} />
          {navSwitch}
          <Box flex="1" minH="0">
            {sidebarContent}
          </Box>
          {footerBar}
        </Flex>

        <Box as="main" flex="1" minW="0" h="full">
          {children}
        </Box>

        {asideContent && isAsideOpen ? (
          <Box
            w={{ lg: "430px", xl: "500px" }}
            flexShrink={0}
            h="full"
            borderInlineStartWidth="1px"
            borderColor="border"
          >
            {asideContent}
          </Box>
        ) : null}
      </Flex>
    );
  }

  const isMobileOverlayOpen =
    effectiveSidebarOpen || Boolean(asideContent && isAsideOpen);

  return (
    <Flex direction="column" h="100dvh" w="full" overflow="hidden" bg="bg">
      <Flex
        direction="column"
        flex="1"
        minH="0"
        w="full"
        inert={isMobileOverlayOpen ? true : undefined}
      >
        <BrandStatusBar
          brandTitle={brandTitle}
          leadingAction={
            <Button
              type="button"
              variant="outline"
              size="sm"
              minH="34px"
              px="2.5"
              gap="1.5"
              onClick={() => setSidebarOpen(true)}
            >
              <SidebarGlyph size={15} />
              {mobileTriggerLabel}
            </Button>
          }
        />

        <Box as="main" flex="1" minH="0" w="full">
          {children}
        </Box>
      </Flex>

      <Drawer.Root
        open={effectiveSidebarOpen}
        onOpenChange={(details) => setSidebarOpen(details.open)}
        placement="start"
        lazyMount
        unmountOnExit
      >
        <Portal>
          <Drawer.Backdrop />
          <Drawer.Positioner>
            <Drawer.Content
              bg="bg.subtle"
              inert={!effectiveSidebarOpen ? true : undefined}
            >
              <Drawer.Header
                px="4"
                py="3"
                borderBottomWidth="1px"
                borderColor="border.subtle"
              >
                <Flex align="center" justify="space-between">
                  <Drawer.Title fontSize="md">{mobileDrawerTitle}</Drawer.Title>
                  <Drawer.CloseTrigger asChild>
                    <Button
                      type="button"
                      size="sm"
                      minW="34px"
                      minH="34px"
                      px="2"
                      variant="ghost"
                      aria-label={mobileCloseLabel}
                    >
                      <CloseGlyph size={16} />
                    </Button>
                  </Drawer.CloseTrigger>
                </Flex>
              </Drawer.Header>
              <Drawer.Body
                p="0"
                display="flex"
                flexDirection="column"
                minH="0"
                aria-hidden={!effectiveSidebarOpen ? "true" : undefined}
                inert={!effectiveSidebarOpen ? true : undefined}
              >
                {navSwitch}
                <Box flex="1" minH="0">
                  {sidebarContent}
                </Box>
                {footerBar}
              </Drawer.Body>
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>

      {asideContent ? (
        <Drawer.Root
          open={isAsideOpen}
          onOpenChange={(details) => onAsideOpenChange?.(details.open)}
          placement="end"
          size="full"
          lazyMount
          unmountOnExit
        >
          <Portal>
            <Drawer.Backdrop />
            <Drawer.Positioner>
              <Drawer.Content
                bg="bg.subtle"
                inert={!isAsideOpen ? true : undefined}
              >
                <Drawer.Title srOnly>{asideTitle}</Drawer.Title>
                <Drawer.Body
                  p="0"
                  display="flex"
                  flexDirection="column"
                  minH="0"
                  aria-hidden={!isAsideOpen ? "true" : undefined}
                  inert={!isAsideOpen ? true : undefined}
                >
                  {asideContent}
                </Drawer.Body>
              </Drawer.Content>
            </Drawer.Positioner>
          </Portal>
        </Drawer.Root>
      ) : null}
    </Flex>
  );
}
