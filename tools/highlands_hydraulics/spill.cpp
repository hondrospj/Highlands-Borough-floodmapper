// Four-neighbour, multi-source minimax paths on the conditioned DEM.
// Boundary and pipe endpoints have independent controlling heads. A cheaper
// surface path can supersede a previously queued high pipe sill.
#include <algorithm>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

using std::int16_t;
using std::int32_t;
constexpr int16_t missing = std::numeric_limits<int16_t>::min();
constexpr int16_t unreachable = std::numeric_limits<int16_t>::max();
constexpr int max_stage = 200;

template <typename T>
std::vector<T> read_grid(const char* path, std::size_t count) {
    std::ifstream stream(path, std::ios::binary | std::ios::ate);
    if (!stream || stream.tellg() != static_cast<std::streamoff>(count * sizeof(T)))
        throw std::runtime_error(std::string("Wrong grid size: ") + path);
    stream.seekg(0);
    std::vector<T> grid(count);
    stream.read(reinterpret_cast<char*>(grid.data()), count * sizeof(T));
    if (!stream) throw std::runtime_error("Grid read failed");
    return grid;
}

int main(int argc, char** argv) {
    try {
        if (argc != 7) throw std::runtime_error("width height terrain.i16 tidal.u8 endpoints.txt result.i16");
        const int width = std::stoi(argv[1]), height = std::stoi(argv[2]);
        const auto count = static_cast<long long>(width) * height;
        if (width <= 0 || height <= 0 || count > std::numeric_limits<int32_t>::max())
            throw std::runtime_error("Invalid dimensions");
        auto terrain = read_grid<int16_t>(argv[3], count);
        auto tidal = read_grid<uint8_t>(argv[4], count);
        int min_stage = 0;
        for (int16_t z : terrain)
            if (z != missing) min_stage = std::min(min_stage, int(z));
        std::vector<std::vector<int32_t>> buckets(max_stage - min_stage + 1);
        std::vector<int16_t> head(count, unreachable);
        auto relax = [&](int32_t cell, int stage) {
            if (terrain[cell] == missing) return;
            stage = std::max(stage, int(terrain[cell]));
            if (stage <= max_stage && stage < head[cell]) {
                head[cell] = static_cast<int16_t>(stage);
                buckets[stage - min_stage].push_back(cell);
            }
        };
        for (int32_t i=0; i<count; ++i) if (tidal[i]) relax(i, terrain[i]);
        std::ifstream endpoints(argv[5]);
        if (!endpoints) throw std::runtime_error("Missing endpoint list");
        int32_t cell;
        int sill;
        while (endpoints >> cell >> sill) {
            if (cell < 0 || cell >= count) throw std::runtime_error("Invalid endpoint index");
            relax(cell, sill);
        }
        if (!endpoints.eof()) throw std::runtime_error("Malformed endpoint");
        for (int stage=min_stage; stage<=max_stage; ++stage) {
            auto& bucket = buckets[stage - min_stage];
            for (std::size_t i=0; i<bucket.size(); ++i) {
                int32_t p = bucket[i];
                if (head[p] != stage) continue;
                const int col = p % width;
                if (col) relax(p-1, stage);
                if (col+1 < width) relax(p+1, stage);
                if (p >= width) relax(p-width, stage);
                if (p < count-width) relax(p+width, stage);
            }
            std::vector<int32_t>().swap(bucket);
        }
        std::ofstream out(argv[6], std::ios::binary);
        out.write(reinterpret_cast<const char*>(head.data()), count * sizeof(int16_t));
        if (!out) throw std::runtime_error("Grid write failed");
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
