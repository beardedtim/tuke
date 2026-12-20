import { useRegisterSW } from "virtual:pwa-register/react";
import { toaster } from "@tuke/components";
import { useEffect } from "react";

const UPDATE_TOAST_ID = "pwa-update";

export function PwaUpdatePrompt() {
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;

      const checkForUpdate = () => {
        if (navigator.onLine) {
          void registration.update();
        }
      };

      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          checkForUpdate();
        }
      });
      window.addEventListener("online", checkForUpdate);
    },
  });

  useEffect(() => {
    if (!needRefresh || toaster.isVisible(UPDATE_TOAST_ID)) {
      return;
    }

    toaster.create({
      id: UPDATE_TOAST_ID,
      title: "Update available",
      description: "A new version of tuke is ready.",
      type: "info",
      duration: Number.POSITIVE_INFINITY,
      closable: true,
      action: {
        label: "Reload",
        onClick: () => {
          void updateServiceWorker(true);
        },
      },
    });
  }, [needRefresh, updateServiceWorker]);

  return null;
}
