# C3 · UI Hard Assertions & Visual Verification Protocol (On-Demand)

- **Trigger**: Adding or changing Web/App/desktop UI layout or interactive flows (exempt: pure copy/static constant edits with no layout/flow change; isolated component previews are valid for library work but must not pose as full host E2E).
- **Rules**:
  1. **Live runtime capture**: Exercise the real running app and retain screenshot/video, console, and network logs — never substitute static mockups for E2E evidence.
  2. **DOM / geometry / payload assertions first**: Run deterministic checks verifying core elements are non-empty and visible, zero unexpected horizontal overflow (`scrollWidth <= clientWidth`), images loaded (`naturalWidth > 0`), real DOM/URL state change after interactions, and no silent business errors inside `HTTP 200` bodies (e.g. GraphQL `errors`). Never allow-list away new `console.error`/`5xx`/`pageerror`.
  3. **Concrete anti-hallucination inspection**: Ban generic claims like "looks good". Cite specific observed labels, dynamic numbers, and relative positions from the screenshot (text-only models must explicitly disclose DOM/log-only verification).
