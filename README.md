# Composio Endpoint Validator Agent

An AI agent that validates API endpoint executability using Composio's proxyExecute().

## What it does
- Tests 16 Gmail + Google Calendar endpoints
- Classifies each as: valid, invalid_endpoint, insufficient_scopes, or error
- Resolves path parameter dependencies dynamically
- Generates a report.json with full results

## Results
- 13/16 valid
- 3 invalid (correctly identified fake endpoints)
- 0 errors

## Run it
```bash
cd endpoint-tester
bun src/run.ts
```

## Stack
- Bun runtime
- TypeScript
- Composio SDK (@composio/core)