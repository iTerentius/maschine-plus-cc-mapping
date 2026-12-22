// Runs the bridge outside a plug-in: pushes the CCs given on the command line as if they came
// from the audio thread, waits, and exits. Uses CCBRIDGE_DIR for mappings.txt and bridge.log.
//   bridge_harness <seconds> [ch:cc:value | wait:ms ...]
#include "../Source/Bridge.h"
#include <cstdio>
#include <cstdlib>
#include <thread>

int main (int argc, char** argv)
{
    int seconds = argc > 1 ? std::atoi (argv[1]) : 3;
    {
        Bridge bridge ("harness");
        std::this_thread::sleep_for (std::chrono::milliseconds (500));
        for (int i = 2; i < argc; ++i)
        {
            int ch = 0, cc = 0, v = 0, ms = 0;
            if (std::sscanf (argv[i], "wait:%d", &ms) == 1)
                std::this_thread::sleep_for (std::chrono::milliseconds (ms));
            else if (std::sscanf (argv[i], "%d:%d:%d", &ch, &cc, &v) == 3)
                bridge.push ((uint8_t) (0xB0 | ((ch - 1) & 0x0F)), (uint8_t) cc, (uint8_t) v);
        }
        std::this_thread::sleep_for (std::chrono::seconds (seconds));
    }
    return 0;
}
