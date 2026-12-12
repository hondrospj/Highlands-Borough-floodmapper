// Fastest four-neighbour route preserving the one-foot minimax entry sill.
#include <array>
#include <cstdint>
#include <fstream>
#include <limits>
#include <iostream>
#include <stdexcept>
#include <vector>

int main(int argc, char** argv) {
    try {
        if (argc != 8) throw std::runtime_error("width height spill.i16 coastal.u8 roads.u8 inlets.txt seconds.i16");
        const int width = std::stoi(argv[1]), height = std::stoi(argv[2]);
        const int count = width * height;
        std::vector<int16_t> spill(count);
        std::vector<uint8_t> coast(count), roads(count);
        auto read = [](const char* path, auto& data) {
            std::ifstream f(path, std::ios::binary | std::ios::ate);
            const auto size = data.size() * sizeof(data[0]);
            if (!f || f.tellg() != static_cast<std::streamoff>(size)) throw std::runtime_error(path);
            f.seekg(0);
            if (!f.read(reinterpret_cast<char*>(data.data()), size)) throw std::runtime_error(path);
        };
        read(argv[3], spill);
        read(argv[4], coast);
        read(argv[5], roads);
        // Eighth-seconds per one-foot edge. Half the step is in each cell:
        // land costs 4 ticks per half-foot (60 ft/min); roads cost 1 (240 ft/min).
        constexpr int road_half = 1, land_half = 4, ring = 2*land_half + 1;
        constexpr int unknown = std::numeric_limits<int>::max();
        std::vector<int> arrival(count, unknown);
        std::array<std::vector<int>, ring> queue;
        size_t pending = 0;
        auto relax = [&](int cell, int time) {
            if (time >= arrival[cell]) return;
            arrival[cell] = time;
            queue[time % ring].push_back(cell);
            ++pending;
        };
        auto seed = [&](int cell) { relax(cell, 0); };
        for (int i = 0; i < count; ++i) if (coast[i] && spill[i] <= 0) seed(i);
        std::ifstream inlets(argv[6]);
        if (!inlets) throw std::runtime_error(argv[6]);
        int inlet, sill;
        while (inlets >> inlet >> sill) {
            if (inlet < 0 || inlet >= count) throw std::runtime_error("Invalid inlet");
            // Conditioned terrain may raise the effective inlet above its raw rim.
            if (spill[inlet] >= sill && spill[inlet] != 32767) seed(inlet);
        }
        if (!inlets.eof()) throw std::runtime_error("Invalid inlet record");
        for (int time=0; pending; ++time) {
            auto& bucket = queue[time % ring];
            for (const int p : bucket) {
                --pending;
                if (arrival[p] != time) continue;
                auto visit = [&](int q) {
                    if (spill[q] < spill[p] || spill[q] == 32767) return;
                    const int cost = (roads[p] ? road_half : land_half) +
                                     (roads[q] ? road_half : land_half);
                    relax(q, time + cost);
                };
                if (p % width) visit(p-1);
                if (p % width < width-1) visit(p+1);
                if (p >= width) visit(p-width);
                if (p < count-width) visit(p+width);
            }
            bucket.clear();
        }
        std::vector<int16_t> seconds(count, 32767);
        for (int i=0; i<count; ++i) {
            if (arrival[i] == unknown) continue;
            const int rounded = (arrival[i]+7)/8;
            if (rounded >= 32767) throw std::runtime_error("Travel time overflow");
            seconds[i] = static_cast<int16_t>(rounded);
        }
        std::ofstream out(argv[7], std::ios::binary);
        if (!out.write(reinterpret_cast<const char*>(seconds.data()), count * sizeof(int16_t)))
            throw std::runtime_error(argv[7]);
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
