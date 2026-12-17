#include "Http.h"

#include <arpa/inet.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <cstring>

namespace
{
std::string lower (std::string s)
{
    std::transform (s.begin(), s.end(), s.begin(), [] (unsigned char c) { return (char) std::tolower (c); });
    return s;
}

std::string dechunk (const std::string& in)
{
    std::string out;
    size_t p = 0;
    while (p < in.size())
    {
        auto eol = in.find ("\r\n", p);
        if (eol == std::string::npos) break;
        auto size = std::strtoul (in.substr (p, eol - p).c_str(), nullptr, 16);
        if (size == 0) break;
        out += in.substr (eol + 2, size);
        p = eol + 2 + size + 2;
    }
    return out;
}
} // namespace

HttpResponse httpPost (const std::string& host, int port, const std::string& path,
                       const std::string& body, const std::string& sessionId, int timeoutMs)
{
    HttpResponse r;

    addrinfo hints {};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    addrinfo* res = nullptr;
    if (getaddrinfo (host.c_str(), std::to_string (port).c_str(), &hints, &res) != 0 || res == nullptr)
    {
        r.error = "can't resolve " + host;
        return r;
    }

    int fd = -1;
    for (auto* a = res; a != nullptr; a = a->ai_next)
    {
        fd = socket (a->ai_family, a->ai_socktype, a->ai_protocol);
        if (fd < 0) continue;
        timeval tv { timeoutMs / 1000, (timeoutMs % 1000) * 1000 };
        setsockopt (fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
        setsockopt (fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
        int one = 1;
        setsockopt (fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
        if (connect (fd, a->ai_addr, a->ai_addrlen) == 0) break;
        close (fd);
        fd = -1;
    }
    freeaddrinfo (res);
    if (fd < 0)
    {
        r.error = "can't connect to " + host + ":" + std::to_string (port) + " (" + std::strerror (errno) + ")";
        return r;
    }

    std::string req = "POST " + path + " HTTP/1.1\r\n"
                      "Host: " + host + ":" + std::to_string (port) + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Accept: application/json, text/event-stream\r\n"
                      "Connection: close\r\n";
    if (! sessionId.empty()) req += "Mcp-Session-Id: " + sessionId + "\r\n";
    req += "Content-Length: " + std::to_string (body.size()) + "\r\n\r\n" + body;

    for (size_t sent = 0; sent < req.size();)
    {
        auto n = send (fd, req.data() + sent, req.size() - sent, MSG_NOSIGNAL);
        if (n <= 0) { r.error = std::string ("send failed: ") + std::strerror (errno); close (fd); return r; }
        sent += (size_t) n;
    }

    std::string raw;
    char buf[8192];
    for (;;)
    {
        auto n = recv (fd, buf, sizeof buf, 0);
        if (n > 0) { raw.append (buf, (size_t) n); continue; }
        if (n < 0 && raw.empty()) r.error = std::string ("no response: ") + std::strerror (errno);
        break;
    }
    close (fd);

    auto headerEnd = raw.find ("\r\n\r\n");
    if (headerEnd == std::string::npos)
    {
        if (r.error.empty()) r.error = "malformed response";
        return r;
    }

    std::string head = raw.substr (0, headerEnd);
    r.body = raw.substr (headerEnd + 4);
    bool chunked = false;
    size_t lineStart = 0;
    bool first = true;
    while (lineStart < head.size())
    {
        auto eol = head.find ("\r\n", lineStart);
        if (eol == std::string::npos) eol = head.size();
        auto line = head.substr (lineStart, eol - lineStart);
        lineStart = eol + 2;
        if (first)
        {
            first = false;
            auto sp = line.find (' ');
            if (sp != std::string::npos) r.status = std::atoi (line.c_str() + sp + 1);
            continue;
        }
        auto colon = line.find (':');
        if (colon == std::string::npos) continue;
        auto key = lower (line.substr (0, colon));
        auto value = line.substr (colon + 1);
        value.erase (0, value.find_first_not_of (' '));
        if (key == "content-type") r.contentType = value;
        else if (key == "mcp-session-id") r.sessionId = value;
        else if (key == "transfer-encoding" && lower (value).find ("chunked") != std::string::npos) chunked = true;
    }
    if (chunked) r.body = dechunk (r.body);
    return r;
}
