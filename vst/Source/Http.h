#pragma once
// Tiny HTTP/1.1 client over POSIX sockets, enough for Maschine's MCP server on localhost.
// No libcurl: the plug-in should depend only on what the Maschine+ release image has.

#include <string>

struct HttpResponse
{
    int status = 0;            // 0 = no response (see error)
    std::string contentType;
    std::string sessionId;     // Mcp-Session-Id header
    std::string body;
    std::string error;
};

HttpResponse httpPost (const std::string& host, int port, const std::string& path,
                       const std::string& body, const std::string& sessionId, int timeoutMs);
