#!/bin/bash
# usage: tools/mcpcall.sh <tool> ['{"json":"args"}']   (MPLUS_MCP overrides the endpoint)
# Prints the first 3000 characters of the result text.
H="${MPLUS_MCP:-http://192.168.99.1:3019/mcp}"; A=(-H 'Accept: application/json, text/event-stream' -H 'Content-Type: application/json')
S=$(curl -sS -D - -o /dev/null --max-time 5 $H "${A[@]}" -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"probe","version":"0.1"}}}' | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}' | tr -d '\r')
curl -sS --max-time 5 $H -H "Mcp-Session-Id: $S" "${A[@]}" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' >/dev/null
curl -sS --max-time 330 $H -H "Mcp-Session-Id: $S" "${A[@]}" -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":${2:-{\}}}}" | python3 -I -c 'import json,sys; r=json.load(sys.stdin); res=r.get("result",r); print("ERROR:" if res.get("isError") else "", end=""); [print(x.get("text",x)[:3000]) for x in res.get("content",[res])]'
