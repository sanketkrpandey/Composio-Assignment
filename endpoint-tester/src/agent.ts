import { Composio } from "@composio/core";
import type { EndpointDefinition, EndpointReport, TestReport } from "./types";

// Real connected account IDs
const ACCOUNT_MAP: Record<string, string> = {
  gmail: "ca_LnaEsI6qBFE7",
  googlecalendar: "ca_tlqTY7MVqUYR",
};

// Cache for resolved path parameters
const resolvedIds: Record<string, string> = {};

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function getAccountId(endpoint: EndpointDefinition): string {
  const path = endpoint.path.toLowerCase();
  if (path.includes("gmail") || path.includes("mail")) return ACCOUNT_MAP.gmail;
  if (path.includes("calendar")) return ACCOUNT_MAP.googlecalendar;
  return ACCOUNT_MAP.gmail;
}

function classifyStatus(httpStatus: number): EndpointReport["status"] {
  if (httpStatus >= 200 && httpStatus < 300) return "valid";
  if (httpStatus === 404 || httpStatus === 405) return "invalid_endpoint";
  if (httpStatus === 403 || httpStatus === 401) return "insufficient_scopes";
  return "error";
}

function truncateAndRedact(body: unknown): unknown {
  if (!body) return body;
  let str = JSON.stringify(body);
  str = str
    .replace(/"emailAddress":"[^"]+"/g, '"emailAddress":"[REDACTED]"')
    .replace(/"from":"[^"]+"/g, '"from":"[REDACTED]"')
    .replace(/"to":"[^"]+"/g, '"to":"[REDACTED]"')
    .replace(/"snippet":"[^"]+"/g, '"snippet":"[REDACTED]"')
    .replace(/"subject":"[^"]+"/g, '"subject":"[REDACTED]"');
  if (str.length > 800) str = str.slice(0, 800) + "...[truncated]";
  try { return JSON.parse(str); } catch { return str; }
}

function stripBasePath(path: string): string {
  // Gmail needs full path kept — Composio handles gmail base URL separately
  // Calendar doubles up /calendar/v3 so we strip it
  if (path.startsWith("/calendar/v3")) return path.replace("/calendar/v3", "");
  return path;
}

function buildBody(endpoint: EndpointDefinition): Record<string, unknown> | null {
  if (!endpoint.parameters.body) return null;
  const body: Record<string, unknown> = {};
  for (const field of endpoint.parameters.body.fields) {
    if (!field.required) continue;
    switch (field.name) {
      case "raw": {
        const email = "From: test@example.com\r\nTo: sanketkumar.test2026@gmail.com\r\nSubject: Composio Test\r\n\r\nTest body";
        body["raw"] = Buffer.from(email).toString("base64");
        break;
      }
      case "message": {
        const email = "From: test@example.com\r\nTo: sanketkumar.test2026@gmail.com\r\nSubject: Draft Test\r\n\r\nDraft body";
        body["message"] = { raw: Buffer.from(email).toString("base64") };
        break;
      }
      case "summary":
        body["summary"] = "Composio Validation Test";
        break;
      case "start":
        body["start"] = { dateTime: "2026-04-01T10:00:00Z", timeZone: "UTC" };
        break;
      case "end":
        body["end"] = { dateTime: "2026-04-01T11:00:00Z", timeZone: "UTC" };
        break;
      default:
        if (field.type === "string") body[field.name] = "test";
        else if (field.type === "integer") body[field.name] = 1;
        else if (field.type === "boolean") body[field.name] = true;
        else if (field.type === "object") body[field.name] = {};
    }
  }
  return Object.keys(body).length > 0 ? body : null;
}

function buildQueryParams(endpoint: EndpointDefinition) {
  const params: { in: "query"; name: string; value: unknown }[] = [];
  for (const p of endpoint.parameters.query) {
    if (!p.required) continue;
    if (p.type === "integer") params.push({ in: "query", name: p.name, value: 5 });
    else if (p.type === "boolean") params.push({ in: "query", name: p.name, value: true });
    else params.push({ in: "query", name: p.name, value: "test" });
  }
  const isListEndpoint = endpoint.parameters.path.length === 0 && endpoint.method === "GET";
  if (isListEndpoint && !params.some(p => p.name === "maxResults")) {
    params.push({ in: "query", name: "maxResults", value: 5 });
  }
  return params;
}

// ─── DEPENDENCY RESOLVER ─────────────────────────────────────────────────────

async function resolvePathParams(
  endpoint: EndpointDefinition,
  composio: Composio,
  allEndpoints: EndpointDefinition[]
): Promise<string | null> {
  let path = endpoint.path;

  for (const param of endpoint.parameters.path) {
    const placeholder = `{${param.name}}`;
    if (!path.includes(placeholder)) continue;

    if (resolvedIds[param.name]) {
      path = path.replace(placeholder, resolvedIds[param.name]);
      continue;
    }

    const resourceHint = param.name.replace(/Id$/, "s");
    const listEndpoint = allEndpoints.find(
      ep =>
        ep.method === "GET" &&
        ep.parameters.path.length === 0 &&
        ep.path !== endpoint.path &&
        ep.path.includes(resourceHint)
    );

    if (!listEndpoint) {
      console.log(`  ⚠ No list endpoint found for param: ${param.name}`);
      return null;
    }

    try {
      console.log(`  → Fetching ${param.name} from ${listEndpoint.path}`);
      const accountId = getAccountId(listEndpoint);
      const listResult = await composio.tools.proxyExecute({
        endpoint: stripBasePath(listEndpoint.path),
        method: "GET",
        connectedAccountId: accountId,
        parameters: [{ in: "query", name: "maxResults", value: 3 }],
      });

      const data = listResult.data as Record<string, unknown>;
      const items =
        (data?.messages as { id: string }[]) ||
        (data?.events as { id: string }[]) ||
        (data?.threads as { id: string }[]) ||
        (data?.items as { id: string }[]) ||
        (data?.labels as { id: string }[]) ||
        [];

      if (items.length > 0 && items[0]?.id) {
        resolvedIds[param.name] = items[0].id;
        path = path.replace(placeholder, items[0].id);
        console.log(`  ✓ Resolved ${param.name} = ${items[0].id}`);
      } else {
        console.log(`  ⚠ List returned no items for ${param.name}`);
        return null;
      }
    } catch (err) {
      console.log(`  ⚠ Failed to resolve ${param.name}:`, err);
      return null;
    }
  }

  return path;
}

// ─── SINGLE ENDPOINT TESTER ──────────────────────────────────────────────────

async function testEndpoint(
  endpoint: EndpointDefinition,
  composio: Composio,
  allEndpoints: EndpointDefinition[]
): Promise<EndpointReport> {
  console.log(`\nTesting: ${endpoint.method} ${endpoint.path}`);

  const connectedAccountId = getAccountId(endpoint);

  try {
    const resolvedPath = await resolvePathParams(endpoint, composio, allEndpoints);

    if (resolvedPath === null) {
      return {
        tool_slug: endpoint.tool_slug,
        method: endpoint.method,
        path: endpoint.path,
        status: "error",
        http_status_code: null,
        response_summary: "Could not resolve required path parameter — dependency list endpoint returned no items.",
        response_body: null,
        required_scopes: endpoint.required_scopes,
        available_scopes: [],
      };
    }

    const parameters = buildQueryParams(endpoint);
    const body = buildBody(endpoint);

    const result = await composio.tools.proxyExecute({
      endpoint: stripBasePath(resolvedPath),
      method: endpoint.method as "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
      connectedAccountId,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(body ? { body } : {}),
    });

    const status = classifyStatus(result.status);
    const safeBody = truncateAndRedact(result.data);

    const summaryMap: Record<string, string> = {
      valid: `Successfully executed. HTTP ${result.status} — endpoint exists and responded with valid data.`,
      invalid_endpoint: `Endpoint does not exist. HTTP ${result.status} — path or method is fake or incorrect.`,
      insufficient_scopes: `Permission denied. HTTP ${result.status} — account lacks required scopes: ${endpoint.required_scopes.join(", ")}.`,
      error: `Unexpected error. HTTP ${result.status} — bad request or server issue.`,
    };

    console.log(`  → ${status.toUpperCase()} (HTTP ${result.status})`);

    return {
      tool_slug: endpoint.tool_slug,
      method: endpoint.method,
      path: endpoint.path,
      status,
      http_status_code: result.status,
      response_summary: summaryMap[status],
      response_body: safeBody,
      required_scopes: endpoint.required_scopes,
      available_scopes: [],
    };

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`  → ERROR: ${message}`);

    const statusMatch = message.match(/^(\d{3})\s/);
    const httpStatus = statusMatch ? parseInt(statusMatch[1]) : null;
    const status = httpStatus ? classifyStatus(httpStatus) : "error";

    return {
      tool_slug: endpoint.tool_slug,
      method: endpoint.method,
      path: endpoint.path,
      status,
      http_status_code: httpStatus,
      response_summary: `Exception: ${message.slice(0, 200)}`,
      response_body: { error: message.slice(0, 300) },
      required_scopes: endpoint.required_scopes,
      available_scopes: [],
    };
  }
}

// ─── MAIN AGENT ──────────────────────────────────────────────────────────────

export async function runAgent(params: {
  composio: Composio;
  connectedAccountId: string;
  endpoints: EndpointDefinition[];
}): Promise<TestReport> {
  const { composio, endpoints } = params;

  console.log(`\n🚀 Testing ${endpoints.length} endpoints...\n`);

  // Run list endpoints first so path params can be resolved from their results
  const sorted = [...endpoints].sort((a, b) => {
    const aHasPath = a.parameters.path.length > 0 ? 1 : 0;
    const bHasPath = b.parameters.path.length > 0 ? 1 : 0;
    return aHasPath - bHasPath;
  });

  const resultMap = new Map<string, EndpointReport>();

  for (const endpoint of sorted) {
    const report = await testEndpoint(endpoint, composio, endpoints);
    resultMap.set(endpoint.tool_slug, report);
  }

  // Restore original order
  const results = endpoints.map(e => resultMap.get(e.tool_slug)!);

  const summary = {
    valid: results.filter(r => r.status === "valid").length,
    invalid_endpoint: results.filter(r => r.status === "invalid_endpoint").length,
    insufficient_scopes: results.filter(r => r.status === "insufficient_scopes").length,
    error: results.filter(r => r.status === "error").length,
  };

  console.log(`\n✅ Done! Valid: ${summary.valid} | Invalid: ${summary.invalid_endpoint} | Scope issues: ${summary.insufficient_scopes} | Errors: ${summary.error}`);

  return {
    timestamp: new Date().toISOString(),
    total_endpoints: endpoints.length,
    results,
    summary,
  };
}
