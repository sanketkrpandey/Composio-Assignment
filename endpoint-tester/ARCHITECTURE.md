# Architecture

<!--
  Describe your agent's architecture here. This document is part of your submission
  and will be used in evaluation. Cover the following:

  1. **Design overview** — How does your agent work? What's the high-level flow?
  2. **Dependency resolution** — How does your agent handle endpoints that need data
     from other endpoints (e.g., fetching an ID before calling a detail endpoint)?
  3. **Avoiding false negatives** — How does your agent minimize misclassifying valid
     endpoints as invalid due to its own mistakes (bad params, missing body, etc.)?
  4. **Classification logic** — How does your agent decide between valid, invalid_endpoint,
     insufficient_scopes, and error?
  5. **Tradeoffs** — What tradeoffs did you make? What would you improve with more time?
  6. **Architecture pattern** — Why did you choose your particular pattern (single agent,
     multi-agent, orchestrator, etc.)? What are the pros and cons?
-->

# Architecture: API Endpoint Executability Validator

## Overview

The agent validates whether API endpoints can be successfully executed using Composio's `proxyExecute()`. Each endpoint is tested independently and classified as `valid`, `invalid_endpoint`, `insufficient_scopes`, or `error`.

## Design

### One test per endpoint
Each endpoint gets its own isolated test run. The agent iterates through all 16 endpoints, running list endpoints first so path parameters can be resolved from their responses.

### Dependency Resolution
Endpoints with path parameters (e.g. `{messageId}`, `{eventId}`) cannot be called with made-up values. The agent resolves them dynamically:
1. Detects `{paramName}` placeholders in the path
2. Derives a resource hint: `messageId → messages`, `eventId → events`
3. Finds a matching list endpoint (GET, no path params, path contains resource hint)
4. Calls the list endpoint, extracts the first item's `id`
5. Substitutes it into the path before calling the target endpoint

Resolved IDs are cached so the list endpoint is only called once per resource type.

### Request Construction
- **Query params**: Required params are filled with sensible defaults (maxResults=5, etc.)
- **Body params**: Required fields are filled based on field name and type. Email `raw` fields get a valid base64-encoded RFC 2822 message. Calendar events get valid `dateTime` objects.
- **Path stripping**: Composio's proxy doubles the base path for some apps (e.g. `/calendar/v3/calendar/v3/...`). The agent strips `/calendar/v3` before passing paths to `proxyExecute()`.

### Classification
| HTTP Status | Classification |
|-------------|---------------|
| 2xx | `valid` |
| 404, 405 | `invalid_endpoint` |
| 403, 401 | `insufficient_scopes` |
| Everything else | `error` |

Errors thrown by the SDK are caught, the HTTP status extracted from the message, and classified the same way.

## Avoiding False Negatives

The biggest risk is misclassifying a valid endpoint as invalid because the agent constructed a bad request. Mitigations:
- Required body fields are always populated with type-appropriate values
- Path parameters are always resolved from real API data, never guessed
- List endpoints always run before detail endpoints (sorted by path param count)
- Errors thrown by the SDK are re-classified by HTTP status, not blindly marked as `error`

## Tradeoffs

- **Sequential execution**: Endpoints run one at a time for simplicity and to avoid rate limits. Parallel execution would be faster but risks hitting API quotas.
- **Hardcoded account map**: The Gmail and Calendar connected account IDs are hardcoded. A more robust solution would look these up dynamically from the Composio API based on toolkit slug.
- **Path stripping**: The `/calendar/v3` stripping is app-specific. A generalizable solution would detect the base URL from the app's auth config and strip it dynamically.
- **No retry logic**: If an endpoint fails due to a transient error, it is not retried. Adding retry with backoff would improve reliability.

## What I'd Improve With More Time

1. **Dynamic account resolution**: Look up connected account IDs by toolkit slug instead of hardcoding
2. **Parallel execution**: Run independent endpoints concurrently with a concurrency limit
3. **Smarter body construction**: Use the field descriptions to infer better values (e.g. detect RFC 2822 format requirement from description)
4. **Retry logic**: Retry on 5xx and timeout errors before classifying as error
5. **Scope detection**: Parse the connected account's actual scopes from the OAuth token and report `available_scopes` accurately

## Architecture Pattern Choice

I chose a sequential single-agent architecture over a multi-agent pattern for simplicity and reliability within the time constraint. Each endpoint is treated as an independent test unit — the agent loops through all endpoints, runs list endpoints first to build a resolved ID cache, then tests detail endpoints using those cached IDs. A multi-agent pattern (one agent instance per endpoint running concurrently) would be faster at scale but adds complexity around shared state for the ID cache. The sequential approach avoids race conditions and is easier to debug — which matters more when correctness is the primary goal.