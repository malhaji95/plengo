/// The API address the app calls. A web build made with an empty `API_BASE_URL` (or `/`) calls the
/// API on its own origin, where the host forwards `/api` to the server (Vercel or Cloudflare Pages
/// demo hosting, docs/demo-hosting.md), so the session cookie is first-party.
String resolveApiBaseUrl(String configured, {required bool isWeb, required Uri page}) {
  final value = configured.trim();
  if (isWeb && (value.isEmpty || value == '/')) return page.origin;
  return value;
}
