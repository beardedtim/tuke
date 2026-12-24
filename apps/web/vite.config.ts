import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const API_TARGET = process.env.API_PROXY_TARGET ?? "http://localhost:3001";
const FARO_TARGET = process.env.FARO_PROXY_TARGET ?? "http://localhost:12347";

const proxy = {
  "/api": {
    target: API_TARGET,
    changeOrigin: true,
  },
  "/.well-known": {
    target: API_TARGET,
    changeOrigin: true,
  },
  "/faro": {
    target: FARO_TARGET,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/faro/, ""),
  },
};

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "prompt",
      includeAssets: [
        "favicon-16x16.png",
        "favicon-32x32.png",
        "apple-touch-icon.png",
      ],
      manifest: {
        name: "tuke",
        short_name: "tuke",
        description: "Your personal goal assistant.",
        theme_color: "#09090b",
        background_color: "#09090b",
        display: "standalone",
        start_url: "/",
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-maskable-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/\.well-known\//,
          /^\/faro\//,
        ],
      },
    }),
  ],
  optimizeDeps: {
    include: ["wouter"],
  },
  server: {
    proxy,
    watch: {
      ignored: ["**/data/**"],
    },
  },
  preview: {
    proxy,
    allowedHosts: [
      ".ngrok-free.app",
      ".ngrok-free.dev",
      ".ngrok.app",
      ".ngrok.dev",
      ".ngrok.io",
    ],
  },
});
