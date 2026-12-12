// Four-neighbour distance along paths that preserve the one-foot minimax entry sill.
#include <algorithm>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <vector>

int main(int argc, char** argv) {
    try {
        if (argc != 7) throw std::runtime_error("width height spill.i16 coastal.u8 inlets.txt distance.i16");
        const int width = std::stoi(argv[1]), height = std::stoi(argv[2]);
        const int count = width * height;
        std::vector<int16_t> spill(count), distance(count, 32767);
        std::vector<uint8_t> coast(count);
        auto read = [](const char* path, auto& data) {
            std::ifstream f(path, std::ios::binary | std::ios::ate);
            const auto size = data.size() * sizeof(data[0]);
            if (!f || f.tellg() != static_cast<std::streamoff>(size)) throw std::runtime_error(path);
            f.seekg(0);
            if (!f.read(reinterpret_cast<char*>(data.data()), size)) throw std::runtime_error(path);
        };
        read(argv[3], spill);
        read(argv[4], coast);
        std::vector<int> queue;
        auto seed = [&](int i) {
            if (distance[i] != 0) { distance[i] = 0; queue.push_back(i); }
        };
        for (int i = 0; i < count; ++i) if (coast[i] && spill[i] <= 0) seed(i);
        std::ifstream inlets(argv[5]);
        if (!inlets) throw std::runtime_error(argv[5]);
        int inlet, sill;
        while (inlets >> inlet >> sill) {
            if (inlet < 0 || inlet >= count) throw std::runtime_error("Invalid inlet");
            // Conditioned terrain may raise the effective inlet above its raw rim.
            if (spill[inlet] >= sill && spill[inlet] != 32767) seed(inlet);
        }
        if (!inlets.eof()) throw std::runtime_error("Invalid inlet record");
        for (size_t k = 0; k < queue.size(); ++k) {
            const int p = queue[k];
            auto visit = [&](int q) {
                if (distance[q] != 32767 || spill[q] < spill[p] || spill[q] == 32767) return;
                if (distance[p] >= 32766) throw std::runtime_error("Travel distance overflow");
                distance[q] = distance[p] + 1;
                queue.push_back(q);
            };
            if (p % width) visit(p-1);
            if (p % width < width-1) visit(p+1);
            if (p >= width) visit(p-width);
            if (p < count-width) visit(p+width);
        }
        std::ofstream out(argv[6], std::ios::binary);
        if (!out.write(reinterpret_cast<const char*>(distance.data()), count * sizeof(int16_t)))
            throw std::runtime_error(argv[6]);
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
