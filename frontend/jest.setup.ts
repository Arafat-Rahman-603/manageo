beforeAll(() => {
  // Ensure test suites have an isolated, non-fallback secret and backend target
  process.env.NEXTAUTH_SECRET =
    process.env.NEXTAUTH_SECRET || "manageo-isolated-test-secret-salt-2026";
  process.env.RUST_BACKEND_URL =
    process.env.RUST_BACKEND_URL || "http://127.0.0.1:4000";
});
