import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  compress: true,
  experimental: {
    serverActions: {
      bodySizeLimit: "50mb",
    },
  },
  async headers() {
    return [
      {
        source: "/(sw.js|firebase-messaging-sw.js|manifest.json)",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-DNS-Prefetch-Control", value: "on" },
          {
            key: "Permissions-Policy",
            value:
              "camera=(self), microphone=(self), display-capture=(self), speaker-selection=(self), geolocation=()",
          },
        ],
      },
    ];
  },
  env: {
    NEXTAUTH_URL: process.env.NEXTAUTH_URL || "http://localhost:3000",
  },
  webpack: (config, { webpack, isServer }) => {
    if (!isServer) {
      config.resolve = {
        ...config.resolve,
        fallback: {
          ...config.resolve?.fallback,
          fs: false,
          net: false,
          tls: false,
          child_process: false,
        },
      };
    }
    config.plugins.push(
      new webpack.DefinePlugin({
        "process.env.NEXTAUTH_URL": JSON.stringify(
          process.env.NEXTAUTH_URL || "http://localhost:3000"
        ),
        "process.env.NEXTAUTH_URL_INTERNAL": JSON.stringify(
          process.env.NEXTAUTH_URL_INTERNAL || process.env.NEXTAUTH_URL || "http://localhost:3000"
        ),
        "process.env.VERCEL_URL": JSON.stringify(
          process.env.VERCEL_URL || ""
        ),
      })
    );
    return config;
  },
};

export default nextConfig;
