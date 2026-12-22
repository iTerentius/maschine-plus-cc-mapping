#pragma once
// The CC bridge: MIDI from the audio thread goes into a lock-free queue; a background thread
// logs it, matches CCs against mappings.txt and sends set_parameter to Maschine's MCP server.
//
// The audio thread only ever calls push(): no locks, no allocation, no I/O.

#include <juce_core/juce_core.h>

#include <algorithm>
#include <atomic>
#include <map>
#include <tuple>
#include <optional>
#include <string>
#include <vector>

struct BridgeMapping
{
    int channel = 0;         // 1-16, 0 = any
    int cc = 0;
    int zoneLo = 0, zoneHi = 127; // the CC values the parameter moves over (a macro zone)
    int group = 1;           // 1-based, as in the mapper's text format
    int sound = 0;           // 1-based, 0 = the group's own chain, -1 = '*' (not supported here)
    int slot = 1;
    int page = 0;            // 0 = not given
    int knob = 0;            // 0 = not given
    std::string param;
    double min = 0.0, max = 1.0;
    std::string text;        // the line as written, for the log

    // The parameter value (0-1) for a CC value: min at the bottom of the zone, max at its top.
    double valueFor (int cc) const
    {
        const double t = std::clamp ((cc - zoneLo) / (double) (zoneHi - zoneLo), 0.0, 1.0);
        return min + t * (max - min);
    }

    // runtime state (background thread only)
    int pending = -1;        // newest CC value not yet sent
    int sent = -1;           // last CC value handled
    double sentValue = -1.0; // last parameter value set
    bool verified = false;
    bool disabled = false;
};

std::optional<BridgeMapping> parseBridgeMapping (const std::string& line, std::string& error);

class Bridge : private juce::Thread
{
public:
    explicit Bridge (const juce::String& variant);
    ~Bridge() override;

    // Audio thread. Returns false if the queue was full (the message is counted as dropped).
    bool push (uint8_t status, uint8_t d1, uint8_t d2) noexcept;

private:
    struct Msg { uint8_t status, d1, d2; };

    void run() override;
    void log (const juce::String& line);
    void loadConfig (bool force);
    void parseConfigFile (const juce::File& f, std::vector<BridgeMapping>& into, bool settingsOnly);
    void checkProject();
    bool mcpConnect();
    juce::var mcpCall (const juce::String& tool, const juce::var& args, juce::String& error, double& ms);
    void handle (const Msg& m);
    void sendPending();
    bool verify (BridgeMapping& m);
    void report();

    juce::String variant;
    juce::String instanceId;

    juce::AbstractFifo fifo { 4096 };
    std::vector<Msg> queue = std::vector<Msg> (4096);
    std::atomic<uint64_t> dropped { 0 };

    juce::File dir, logFile, mappingFile;
    juce::Time mappingTime;
    std::string projectName;        // the open project, from get_project
    juce::File projectFile;         // projects/<name>.txt, used when it exists
    juce::Time projectFileTime;
    bool projectFileExisted = false;
    bool connectFailLogged = false;
    std::unique_ptr<juce::FileOutputStream> out;

    std::string host = "127.0.0.1";
    int port = 3019;
    int ratePerSecond = 20;      // per slot: a macro's targets in one slot move in one call
    bool logEveryMessage = true;
    bool logCcOnly = false;
    std::vector<BridgeMapping> mappings;
    std::map<std::tuple<int, int, int>, double> lastSendMs; // per slot (group, sound, slot)

    std::string session;
    double backoffUntilMs = 0.0;
    int rpcId = 1;

    uint64_t received = 0, ccs = 0, calls = 0, failures = 0;
    double callMsTotal = 0.0, callMsMax = 0.0;
    double lastReportMs = 0.0;
};
