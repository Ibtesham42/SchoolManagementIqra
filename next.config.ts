import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]
    : []),
];

const nextConfig: NextConfig = {
  // Vercel is the hosting platform (ADR-062). Elsewhere (local, CI) the build stays a self-contained Node server.
  output: process.env.VERCEL ? undefined : "standalone",
  // Fixed into the build, for server and browser code alike: start-up rules (lib/deploy-target) and the upload limit.
  env: {
    DEPLOY_PLATFORM: process.env.VERCEL ? "vercel" : "",
    DEPLOY_ENV: process.env.VERCEL ? (process.env.VERCEL_ENV ?? "") : "",
  },
  poweredByHeader: false,
  // KI-119: exceljs is loaded from node_modules at run time, not bundled — its unzipper 0.12 (security override) has a
  // lazy require("@aws-sdk/client-s3") in an S3 helper the app never calls, which the bundler can't resolve.
  serverExternalPackages: ["@node-rs/argon2", "pg", "exceljs"],
  // KI-056: standalone tracing copies sharp's .node binary but not the libvips shared libraries it loads
  // (Windows: libvips-42.dll, libvips-cpp-*.dll; Linux: the separate @img/sharp-libvips-* package), so
  // sharp failed to load in .next/standalone. Include the installed @img platform packages for the API
  // routes that process photos. Only the platforms npm installed are present (build on the target OS).
  outputFileTracingIncludes: {
    "/api/v1/**": ["./node_modules/@img/**/*"],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
