#include "Bridge.h"
#include "Http.h"

#include <regex>
#include <unistd.h>

#ifndef CCBRIDGE_VERSION
 #define CCBRIDGE_VERSION "dev"
#endif

// ---------------------------------------------------------------------------------------------
// Mapping lines: the CC Mapper's text format.
//   ch 1 cc 74 -> group 2 / sound 3 / slot 1 / page 6 / knob 3 / "Cutoff" [0.2..0.8]
//   cc 21 (64..127) -> group 1 / slot 3 / page 1 / knob 2 / "Drive" [0..0.7]
// Lines on one CC form a macro. A zone (lo..hi) limits a line to that part of the CC's travel.

std::optional<BridgeMapping> parseBridgeMapping (const std::string& line, std::string& error)
{
    static const std::regex re (
        R"re(^\s*(?:ch(?:annel)?\s+(\d+)\s+)?cc\s+(\d+)\s*(?:\(\s*(\d+)\s*\.\.\s*(\d+)\s*\)\s*)?(?:->|→)\s*group\s+(\d+)\s*(?:/\s*sound\s+(\d+|\*)\s*)?/\s*slot\s+(\d+)\s*(?:/\s*page\s+(\d+)\s*)?(?:/\s*knob\s+(\d+)\s*)?/\s*"((?:[^"\\]|\\.)*)"\s*(?:\[\s*([\d.]+)\s*\.\.\s*([\d.]+)\s*\])?\s*$)re",
        std::regex::ECMAScript | std::regex::icase);

    std::smatch m;
    if (! std::regex_match (line, m, re))
    {
        error = "can't read";
        return std::nullopt;
    }
    auto num = [&] (size_t i, int def) { return m[i].matched ? std::stoi (m[i].str()) : def; };

    BridgeMapping b;
    b.channel = num (1, 0);
    b.cc = num (2, -1);
    b.zoneLo = num (3, 0);
    b.zoneHi = num (4, 127);
    b.group = num (5, 0);
    b.sound = ! m[6].matched ? 0 : (m[6].str() == "*" ? -1 : std::stoi (m[6].str()));
    b.slot = num (7, 0);
    b.page = num (8, 0);
    b.knob = num (9, 0);
    b.param = std::regex_replace (m[10].str(), std::regex (R"(\\")"), "\"");
    b.min = m[11].matched ? std::stod (m[11].str()) : 0.0;
    b.max = m[12].matched ? std::stod (m[12].str()) : 1.0;
    b.text = line;

    if (b.channel < 0 || b.channel > 16) error = "channel must be 1-16";
    else if (b.cc < 0 || b.cc > 127) error = "cc must be 0-127";
    else if (b.zoneLo < 0 || b.zoneHi > 127 || b.zoneLo >= b.zoneHi) error = "zone must be lo..hi within 0..127, lo below hi";
    else if (b.group < 1) error = "group must be 1 or more";
    else if (b.sound > 16) error = "sound must be 1-16";
    else if (b.slot < 1) error = "slot must be 1 or more";
    else if (b.knob > 8) error = "knob must be 1-8";
    else if (b.knob > 0 && b.page == 0) error = "knob needs a page";
    else if (b.min < 0 || b.min > 1 || b.max < 0 || b.max > 1) error = "range must be within 0..1";
    if (! error.empty()) return std::nullopt;
    return b;
}

// ---------------------------------------------------------------------------------------------

static const char* configTemplate =
    "# CC Bridge: MIDI CC -> Maschine parameters, live.\n"
    "# One mapping per line, in the CC Mapper's format (numbers start at 1):\n"
    "#   cc 21 -> group 1 / sound 1 / slot 1 / page 4 / knob 6 / \"Cutoff\" [0..1]\n"
    "#   cc 22 -> group 1 / slot 1 / page 1 / knob 1 / \"Mix\"      (group chain)\n"
    "# Several lines on one CC make a macro. A zone after the CC limits a line to part of the\n"
    "# knob's travel, holding the range's ends outside it:\n"
    "#   cc 23 (0..63)   -> group 1 / sound 1 / slot 1 / page 4 / knob 6 / \"Cutoff\" [0.2..0.9]\n"
    "#   cc 23 (64..127) -> group 1 / sound 1 / slot 2 / page 1 / knob 2 / \"Drive\" [0..0.6]\n"
    "# 'sound *' is not supported by the bridge yet. Files are reread when they change.\n"
    "#\n"
    "# Per project: projects/<project name>.txt holds that project's mappings and is used instead of\n"
    "# the mappings in this file whenever that project is open. Settings below apply to all projects.\n"
    "#\n"
    "# Settings:\n"
    "#   rate 20          most updates per second, per plug-in slot (each update is an undo step)\n"
    "#   log all          log every MIDI message: all | cc | none\n"
    "#   host 127.0.0.1   the MCP server (port 3019)\n"
    "rate 20\n"
    "log all\n";

static double nowMs() { return juce::Time::getMillisecondCounterHiRes(); }

Bridge::Bridge (const juce::String& v)
    : juce::Thread ("CC Bridge"), variant (v),
      instanceId (juce::String::toHexString (juce::Random::getSystemRandom().nextInt()).substring (0, 4))
{
    // Files live on the SD card on a Maschine+, else in ~/.cc-bridge; CCBRIDGE_DIR overrides both (tests).
    juce::File sd ("/run/media/mmcblk0p1/Native Instruments");
    auto overrideDir = juce::SystemStats::getEnvironmentVariable ("CCBRIDGE_DIR", {});
    dir = overrideDir.isNotEmpty() ? juce::File (overrideDir)
        : sd.isDirectory()         ? sd.getChildFile ("CC Bridge")
                                   : juce::File::getSpecialLocation (juce::File::userHomeDirectory).getChildFile (".cc-bridge");
    dir.createDirectory();
    logFile = dir.getChildFile ("bridge.log");
    mappingFile = dir.getChildFile ("mappings.txt");

    if (logFile.getSize() > 5 * 1024 * 1024)
        logFile.moveFileTo (dir.getChildFile ("bridge.log.1"));
    out = std::make_unique<juce::FileOutputStream> (logFile);
    if (! out->openedOk()) out.reset();

    startThread();
}

Bridge::~Bridge()
{
    stopThread (5000);
}

bool Bridge::push (uint8_t status, uint8_t d1, uint8_t d2) noexcept
{
    const auto scope = fifo.write (1);
    if (scope.blockSize1 + scope.blockSize2 < 1)
    {
        dropped.fetch_add (1, std::memory_order_relaxed);
        return false;
    }
    scope.forEach ([&] (int i) { queue[(size_t) i] = { status, d1, d2 }; });
    return true;
}

void Bridge::log (const juce::String& line)
{
    if (out == nullptr) return;
    auto t = juce::Time::getCurrentTime();
    out->writeText (t.formatted ("%Y-%m-%d %H:%M:%S.") + juce::String (t.getMilliseconds()).paddedLeft ('0', 3)
                        + " [" + instanceId + "] " + line + "\n",
                    false, false, nullptr);
    out->flush();
}

void Bridge::parseConfigFile (const juce::File& f, std::vector<BridgeMapping>& into, bool settingsOnly)
{
    juce::StringArray lines;
    f.readLines (lines);
    static const std::regex setting (R"(^\s*(host|port|rate|log)\s+(\S+)\s*$)", std::regex::icase);
    for (auto& l : lines)
    {
        auto line = l.trim().toStdString();
        if (line.empty() || line[0] == '#') continue;
        std::smatch sm;
        if (std::regex_match (line, sm, setting))
        {
            auto key = juce::String (sm[1].str()).toLowerCase();
            auto val = sm[2].str();
            if (key == "host") host = val;
            else if (key == "port") port = std::stoi (val);
            else if (key == "rate") ratePerSecond = juce::jlimit (1, 200, std::stoi (val));
            else if (key == "log")
            {
                logEveryMessage = (val == "all");
                logCcOnly = (val == "cc");
            }
            continue;
        }
        if (settingsOnly) continue;
        std::string error;
        if (auto m = parseBridgeMapping (line, error))
            into.push_back (*m);
        else
            log (f.getFileName() + ": " + juce::String (error) + ": " + juce::String (line));
    }
}

// Reloads when mappings.txt or the open project's file changed, appeared or disappeared.
// force: after a project switch, which also drops what verify() learned about the old project.
void Bridge::loadConfig (bool force)
{
    if (! mappingFile.existsAsFile())
    {
        mappingFile.replaceWithText (configTemplate);
        log ("wrote a template " + mappingFile.getFullPathName());
    }
    const auto globalTime = mappingFile.getLastModificationTime();
    const bool projectExists = projectFile != juce::File() && projectFile.existsAsFile();
    const auto projTime = projectExists ? projectFile.getLastModificationTime() : juce::Time();
    if (! force && globalTime == mappingTime && projectExists == projectFileExisted && projTime == projectFileTime) return;
    mappingTime = globalTime;
    projectFileExisted = projectExists;
    projectFileTime = projTime;

    std::vector<BridgeMapping> next;
    parseConfigFile (mappingFile, next, projectExists); // settings always; mappings only without a project file
    if (projectExists) parseConfigFile (projectFile, next, false);

    if (! force) // same project: keep what's known about mappings that didn't change
        for (auto& m : next)
            for (auto& old : mappings)
                if (old.text == m.text)
                {
                    m.verified = old.verified;
                    m.disabled = old.disabled;
                    m.sent = old.sent;
                    m.sentValue = old.sentValue;
                    m.page = old.page; // filled in by verify()
                    m.knob = old.knob;
                }
    mappings = std::move (next);
    log ("loaded " + juce::String ((int) mappings.size()) + " mapping(s) from "
         + (projectExists ? "projects/" + projectFile.getFileName() : juce::String ("mappings.txt"))
         + "; rate " + juce::String (ratePerSecond) + "/s; log " + (logEveryMessage ? "all" : logCcOnly ? "cc" : "none"));
}

// Follows the open project: a different project means a different mapping file.
void Bridge::checkProject()
{
    juce::String error;
    double ms = 0;
    auto res = mcpCall ("get_project", juce::var (new juce::DynamicObject()), error, ms);
    if (error.isNotEmpty()) return;
    auto name = res["name"].toString().toStdString();
    if (name == projectName) return;
    projectName = name;
    auto safe = juce::File::createLegalFileName (juce::String (name)).trim();
    projectFile = safe.isEmpty() ? juce::File() : dir.getChildFile ("projects").getChildFile (safe + ".txt");
    log ("project: \"" + juce::String (name) + "\"; mappings in projects/" + safe + ".txt "
         + (projectFile.existsAsFile() ? "(found)" : "(none yet, using mappings.txt)"));
    loadConfig (true);
}

// ---------------------------------------------------------------------------------------------
// MCP

static juce::var rpc (int id, const juce::String& method, const juce::var& params)
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("jsonrpc", "2.0");
    if (id > 0) o->setProperty ("id", id);
    o->setProperty ("method", method);
    if (! params.isVoid()) o->setProperty ("params", params);
    return juce::var (o);
}

static juce::var parseMessage (const HttpResponse& r)
{
    if (r.contentType.find ("event-stream") != std::string::npos)
    {
        juce::var last;
        for (auto& l : juce::StringArray::fromLines (juce::String (r.body)))
            if (l.startsWith ("data:"))
            {
                auto v = juce::JSON::parse (l.substring (5).trim());
                if (v.hasProperty ("result") || v.hasProperty ("error")) last = v;
            }
        return last;
    }
    return juce::JSON::parse (juce::String (r.body));
}

bool Bridge::mcpConnect()
{
    session.clear();
    auto* params = new juce::DynamicObject();
    params->setProperty ("protocolVersion", "2025-11-25");
    params->setProperty ("capabilities", juce::var (new juce::DynamicObject()));
    auto* client = new juce::DynamicObject();
    client->setProperty ("name", "cc-bridge-" + variant);
    client->setProperty ("version", CCBRIDGE_VERSION);
    params->setProperty ("clientInfo", juce::var (client));

    auto t0 = nowMs();
    auto r = httpPost (host, port, "/mcp", juce::JSON::toString (rpc (rpcId++, "initialize", juce::var (params)), true).toStdString(), "", 3000);
    if (r.status != 200)
    {
        if (! connectFailLogged)
            log ("MCP connect failed (retrying quietly): " + juce::String (r.error.empty() ? "HTTP " + std::to_string (r.status) : r.error));
        connectFailLogged = true;
        return false;
    }
    connectFailLogged = false;
    session = r.sessionId;
    httpPost (host, port, "/mcp", juce::JSON::toString (rpc (0, "notifications/initialized", {}), true).toStdString(), session, 3000);
    auto info = parseMessage (r)["result"]["serverInfo"];
    log ("MCP connected in " + juce::String (nowMs() - t0, 1) + " ms: " + info["name"].toString() + " " + info["version"].toString());
    return true;
}

juce::var Bridge::mcpCall (const juce::String& tool, const juce::var& args, juce::String& error, double& ms)
{
    error.clear();
    for (int attempt = 0; attempt < 2; ++attempt)
    {
        if (session.empty() && ! mcpConnect())
        {
            error = "not connected";
            return {};
        }
        auto* params = new juce::DynamicObject();
        params->setProperty ("name", tool);
        params->setProperty ("arguments", args);
        auto t0 = nowMs();
        auto r = httpPost (host, port, "/mcp", juce::JSON::toString (rpc (rpcId++, "tools/call", juce::var (params)), true).toStdString(), session, 3000);
        ms = nowMs() - t0;
        if (r.status == 404 || r.status == 400) { session.clear(); continue; } // session gone: reconnect once
        if (r.status != 200)
        {
            error = r.error.empty() ? juce::String ("HTTP ") + juce::String (r.status) : juce::String (r.error);
            session.clear();
            return {};
        }
        auto msg = parseMessage (r);
        if (msg.hasProperty ("error")) { error = msg["error"]["message"].toString(); return {}; }
        auto result = msg["result"];
        juce::String text;
        if (auto* content = result["content"].getArray())
            for (auto& c : *content)
                if (c["type"].toString() == "text") { text = c["text"].toString(); break; }
        if ((bool) result["isError"]) { error = text; return {}; }
        auto parsed = juce::JSON::parse (text);
        return parsed.isVoid() ? juce::var (text) : parsed;
    }
    error = "session lost";
    return {};
}

// ---------------------------------------------------------------------------------------------

static juce::var targetArgs (const BridgeMapping& m)
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("group_index", m.group - 1);
    o->setProperty ("level", m.sound == 0 ? "group" : "sound");
    if (m.sound > 0) o->setProperty ("sound_index", m.sound - 1);
    o->setProperty ("slot_index", m.slot - 1);
    return juce::var (o);
}

bool Bridge::verify (BridgeMapping& m)
{
    if (m.sound < 0)
    {
        log ("skipping (sound * isn't supported by the bridge): " + juce::String (m.text));
        return false;
    }
    auto args = targetArgs (m);
    if (m.page > 0) args.getDynamicObject()->setProperty ("page_index", m.page - 1);
    juce::String error;
    double ms = 0;
    auto res = mcpCall ("get_parameters", args, error, ms);
    if (error.isNotEmpty())
    {
        log ("can't check " + juce::String (m.text) + ": " + error);
        return false;
    }
    if (auto* pages = res["pages"].getArray())
        for (auto& pg : *pages)
            if (auto* ps = pg["parameters"].getArray())
                for (auto& p : *ps)
                {
                    bool nameOk = p["name"].toString().equalsIgnoreCase (juce::String (m.param));
                    bool knobOk = m.knob == 0 || (int) p["index"] == m.knob - 1;
                    if (nameOk && knobOk)
                    {
                        if (! (bool) p["automatable"])
                            log ("note: \"" + p["name"].toString() + "\" is not automatable; trying anyway");
                        if (m.page == 0) m.page = (int) pg["index"] + 1;
                        if (m.knob == 0) m.knob = (int) p["index"] + 1;
                        log ("mapped " + juce::String (m.text) + " -> " + res["module"].toString() + " page " + juce::String (m.page)
                             + " knob " + juce::String (m.knob) + " (now " + p["display"].toString() + ")");
                        return true;
                    }
                }
    juce::String there;
    if (m.knob > 0)
        if (auto* pages = res["pages"].getArray())
            for (auto& pg : *pages)
                if (auto* ps = pg["parameters"].getArray())
                    for (auto& p : *ps)
                        if ((int) p["index"] == m.knob - 1) there = " (that knob is \"" + p["name"].toString() + "\")";
    log ("no parameter \"" + juce::String (m.param) + "\" there" + there + ", module " + res["module"].toString() + ": " + juce::String (m.text));
    return false;
}

void Bridge::handle (const Msg& msg)
{
    ++received;
    const int type = msg.status & 0xF0, ch = (msg.status & 0x0F) + 1;
    if (type == 0xB0) ++ccs;

    if (logEveryMessage || (logCcOnly && type == 0xB0))
    {
        juce::String what;
        switch (type)
        {
            case 0x80: what = "note off " + juce::String (msg.d1) + " vel " + juce::String (msg.d2); break;
            case 0x90: what = "note on " + juce::String (msg.d1) + " vel " + juce::String (msg.d2); break;
            case 0xA0: what = "poly pressure " + juce::String (msg.d1) + " " + juce::String (msg.d2); break;
            case 0xB0: what = "cc " + juce::String (msg.d1) + " = " + juce::String (msg.d2); break;
            case 0xC0: what = "program " + juce::String (msg.d1); break;
            case 0xD0: what = "channel pressure " + juce::String (msg.d1); break;
            case 0xE0: what = "pitch bend " + juce::String ((msg.d2 << 7) | msg.d1); break;
            default: what = "status 0x" + juce::String::toHexString (msg.status); break;
        }
        log ("midi ch " + juce::String (ch) + " " + what);
    }

    if (type == 0xB0)
        for (auto& m : mappings)
            if (m.cc == msg.d1 && (m.channel == 0 || m.channel == ch))
                m.pending = msg.d2;
}

// Sends what changed: one set_parameters call per plug-in slot, so a macro's targets in one
// slot move together, and at most `rate` calls per second per slot.
void Bridge::sendPending()
{
    const double now = nowMs();
    if (now < backoffUntilMs) return;
    const double interval = 1000.0 / ratePerSecond;

    using Key = std::tuple<int, int, int>;
    std::map<Key, std::vector<BridgeMapping*>> batches;
    for (auto& m : mappings)
    {
        if (m.disabled || m.pending < 0 || m.pending == m.sent) continue;
        const Key key { m.group, m.sound, m.slot };
        if (now - lastSendMs[key] < interval) continue;
        if (! m.verified)
        {
            m.verified = verify (m);
            if (! m.verified)
            {
                if (session.empty()) { backoffUntilMs = now + 2000; return; } // server unreachable: retry later
                m.disabled = true;
                continue;
            }
        }
        // outside its zone a target holds still: nothing to send
        if (std::abs (m.valueFor (m.pending) - m.sentValue) < 1e-9) { m.sent = m.pending; continue; }
        batches[key].push_back (&m);
    }

    for (auto& [key, batch] : batches)
    {
        auto args = targetArgs (*batch.front());
        juce::Array<juce::var> params;
        juce::String what;
        for (auto* m : batch)
        {
            auto* p = new juce::DynamicObject();
            p->setProperty ("page_index", m->page - 1);
            p->setProperty ("parameter_index", m->knob - 1);
            p->setProperty ("value", m->valueFor (m->pending));
            params.add (juce::var (p));
        }
        args.getDynamicObject()->setProperty ("parameters", params);

        juce::String error;
        double ms = 0;
        auto res = mcpCall ("set_parameters", args, error, ms);
        ++calls;
        callMsTotal += ms;
        callMsMax = juce::jmax (callMsMax, ms);
        lastSendMs[key] = nowMs();
        if (error.isNotEmpty())
        {
            ++failures;
            log ("set_parameters failed (" + juce::String (ms, 1) + " ms): " + error);
            if (session.empty()) { backoffUntilMs = now + 2000; return; }
            // Nothing was set. Check each again before the next try (a knob that changed is
            // then skipped alone), and don't retry these values.
            for (auto* m : batch)
            {
                m->sent = m->pending;
                if (batch.size() > 1) m->verified = false;
            }
            continue;
        }
        // the parameters afterwards, for the log: [{name, display, ...}] or {parameters: [...]}
        const juce::var* after = res.isArray() ? &res : res["parameters"].isArray() ? &res["parameters"] : nullptr;
        for (size_t i = 0; i < batch.size(); ++i)
        {
            auto* m = batch[i];
            m->sent = m->pending;
            m->sentValue = m->valueFor (m->pending);
            if (logEveryMessage || logCcOnly)
            {
                juce::String display;
                if (after != nullptr)
                    for (auto& p : *after->getArray())
                        if ((int) p["page_index"] == m->page - 1 && (int) p["index"] == m->knob - 1) display = p["display"].toString();
                what << (what.isEmpty() ? "" : ", ") << juce::String (m->param) << " = "
                     << (display.isNotEmpty() ? display : juce::String (m->sentValue, 3));
            }
        }
        if (logEveryMessage || logCcOnly)
            log ("set cc " + juce::String (batch.front()->cc) + "=" + juce::String (batch.front()->pending) + " -> " + what + " ("
                 + juce::String (ms, 1) + " ms)");
    }
}

void Bridge::report()
{
    juce::String error;
    double ms = 0;
    auto perf = mcpCall ("get_performance", juce::var (new juce::DynamicObject()), error, ms);
    log ("stats: midi " + juce::String ((juce::int64) received) + ", cc " + juce::String ((juce::int64) ccs)
         + ", set_parameters " + juce::String ((juce::int64) calls) + " (avg "
         + juce::String (calls ? callMsTotal / (double) calls : 0.0, 1) + " ms, max " + juce::String (callMsMax, 1) + " ms), failed "
         + juce::String ((juce::int64) failures) + ", dropped " + juce::String ((juce::int64) dropped.load())
         + (error.isEmpty() ? ", cpu " + juce::String ((double) perf["cpu_load_percent"], 1) + "%, overloads "
                                  + perf["audio_overload_count"].toString()
                            : ", performance: " + error));
}

void Bridge::run()
{
    log ("---- CC Bridge " CCBRIDGE_VERSION " (" + variant + ") started in process " + juce::String ((int) getpid()) + "; files in "
         + dir.getFullPathName());
    dir.getChildFile ("projects").createDirectory();
    loadConfig (true);
    mcpConnect();
    checkProject();

    double lastConfigCheck = nowMs();
    uint64_t receivedAtLastReport = 0;
    lastReportMs = nowMs();

    while (! threadShouldExit())
    {
        wait (5); // polling: the audio thread never signals, so it never touches a lock

        if (const int ready = fifo.getNumReady(); ready > 0)
        {
            const auto scope = fifo.read (ready);
            scope.forEach ([&] (int i) { handle (queue[(size_t) i]); });
        }

        sendPending();

        const double now = nowMs();
        if (now - lastConfigCheck > 2000)
        {
            lastConfigCheck = now;
            checkProject();
            loadConfig (false);
        }
        // Stats every 10 s while MIDI arrives, else every 5 minutes.
        if ((received != receivedAtLastReport && now - lastReportMs > 10000) || now - lastReportMs > 300000)
        {
            lastReportMs = now;
            receivedAtLastReport = received;
            report();
        }
    }
    log ("stopped");
}
