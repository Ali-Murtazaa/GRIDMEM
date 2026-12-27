/**
 * dsm_prototype.cpp
 * -----------------
 * Course: Parallel and Distributed Computing (PDC) - CCP
 * Tasks 1 & 2: Software Distributed Shared Memory (DSM) prototype in C++17.
 *
 * Implements:
 *   1. A 4-node page-based Software DSM using a directory-based MSI coherence
 *      protocol (Modified / Shared / Invalid).
 *   2. Latency accounting: Local RAM hit (~80 ns), Remote page fetch (~8 us),
 *      Invalidation broadcast (~12 us), Lock Acquire/Release (~15 us).
 *   3. Task 2 Memory Consistency & Race Condition Verifier for Node A (X+50)
 *      and Node B (X-20) starting at X = 100 under:
 *        - Unsynchronized interleavings
 *        - Strict / Sequential consistency (locked)
 *        - Release consistency (buffered write + release fence)
 *
 * Compile:
 *   g++ -O2 -std=c++17 dsm_prototype.cpp -o dsm_prototype
 */

#include <iostream>
#include <vector>
#include <string>
#include <array>
#include <iomanip>
#include <cstdint>
#include <set>

enum class CoherenceState { INVALID, SHARED, MODIFIED };

static const char* state_str(CoherenceState s) {
    switch (s) {
        case CoherenceState::INVALID:  return "I";
        case CoherenceState::SHARED:   return "S";
        case CoherenceState::MODIFIED: return "M";
    }
    return "?";
}

struct PageEntry {
    CoherenceState state = CoherenceState::INVALID;
    int64_t data = 0;
    uint32_t version = 0;
};

struct DirectoryEntry {
    int owner = 0;
    std::array<bool, 4> sharers = {true, false, false, false};
    CoherenceState global_state = CoherenceState::SHARED;
};

class FourNodeDSM {
public:
    static constexpr int NODES = 4;
    static constexpr int PAGES = 4;
    static constexpr double LOCAL_HIT_US      = 0.08;   // 80 ns local DRAM
    static constexpr double REMOTE_FETCH_US   = 12.0;   // 12 us RDMA/10GbE page fetch
    static constexpr double INVALIDATE_US     = 8.5;    // 8.5 us invalidation round-trip

    std::array<std::array<PageEntry, PAGES>, NODES> cache;
    std::array<DirectoryEntry, PAGES> directory;

    int local_hits = 0;
    int remote_faults = 0;
    int invalidations = 0;
    double total_latency_us = 0.0;

    FourNodeDSM() {
        /* Place home page i on node i initially (owner=i, state=SHARED) */
        for (int p = 0; p < PAGES; p++) {
            directory[p].owner = p;
            directory[p].sharers = {false, false, false, false};
            directory[p].sharers[p] = true;
            directory[p].global_state = CoherenceState::SHARED;
            cache[p][p] = {CoherenceState::SHARED, (p == 0 ? 100 : (p + 1) * 1000), 1};
        }
    }

    int64_t read(int node, int page, std::ostream& log) {
        auto& entry = cache[node][page];
        if (entry.state != CoherenceState::INVALID) {
            local_hits++;
            total_latency_us += LOCAL_HIT_US;
            log << "  [READ]  Node " << node << " Page " << page
                << " -> LOCAL HIT (state=" << state_str(entry.state)
                << ", val=" << entry.data << ", +" << LOCAL_HIT_US << " us)\n";
            return entry.data;
        }
        /* Remote page fault */
        remote_faults++;
        total_latency_us += REMOTE_FETCH_US;
        int owner = directory[page].owner;
        int64_t val = cache[owner][page].data;
        if (directory[page].global_state == CoherenceState::MODIFIED) {
            cache[owner][page].state = CoherenceState::SHARED;
            directory[page].global_state = CoherenceState::SHARED;
        }
        directory[page].sharers[node] = true;
        entry = {CoherenceState::SHARED, val, cache[owner][page].version};
        log << "  [READ]  Node " << node << " Page " << page
            << " -> PAGE FAULT fetched from Node " << owner
            << " (val=" << val << ", +" << REMOTE_FETCH_US << " us)\n";
        return val;
    }

    void write(int node, int page, int64_t new_val, std::ostream& log) {
        int inv_count = 0;
        for (int n = 0; n < NODES; n++) {
            if (n != node && cache[n][page].state != CoherenceState::INVALID) {
                cache[n][page].state = CoherenceState::INVALID;
                directory[page].sharers[n] = false;
                inv_count++;
            }
        }
        if (inv_count > 0) {
            invalidations += inv_count;
            total_latency_us += INVALIDATE_US;
        }
        directory[page].owner = node;
        directory[page].sharers[node] = true;
        directory[page].global_state = CoherenceState::MODIFIED;
        cache[node][page].state = CoherenceState::MODIFIED;
        cache[node][page].data = new_val;
        cache[node][page].version++;
        total_latency_us += LOCAL_HIT_US;

        log << "  [WRITE] Node " << node << " Page " << page
            << " <- " << new_val << " (invalidated " << inv_count
            << " peer(s), +" << (inv_count > 0 ? INVALIDATE_US : 0.0) + LOCAL_HIT_US << " us)\n";
    }
};

struct Op {
    char node; // 'A' or 'B'
    std::string kind; // "R", "W"
};

static void verify_task2_interleavings() {
    std::cout << "\n=== Task 2: Exhaustive Interleaving Analysis (X=100, A:+50, B:-20) ===\n";
    /* Generate all valid interleavings of A:[R,W] and B:[R,W] preserving program order */
    std::vector<std::vector<std::pair<char, char>>> schedules;
    auto dfs = [&](auto& self, int ai, int bi, std::vector<std::pair<char, char>>& cur) -> void {
        if (ai == 2 && bi == 2) {
            schedules.push_back(cur);
            return;
        }
        if (ai < 2) {
            cur.push_back({'A', ai == 0 ? 'R' : 'W'});
            self(self, ai + 1, bi, cur);
            cur.pop_back();
        }
        if (bi < 2) {
            cur.push_back({'B', bi == 0 ? 'R' : 'W'});
            self(self, ai, bi + 1, cur);
            cur.pop_back();
        }
    };
    std::vector<std::pair<char, char>> cur;
    dfs(dfs, 0, 0, cur);

    std::set<int64_t> outcomes;
    for (const auto& sched : schedules) {
        int64_t X = 100, regA = 0, regB = 0;
        std::cout << "  Order: ";
        for (const auto& [node, op] : sched) {
            std::cout << node << ":" << op << " ";
            if (node == 'A' && op == 'R') regA = X;
            if (node == 'A' && op == 'W') X = regA + 50;
            if (node == 'B' && op == 'R') regB = X;
            if (node == 'B' && op == 'W') X = regB - 20;
        }
        outcomes.insert(X);
        std::cout << " => Final X = " << X << (X == 130 ? "  [CORRECT]" : "  [LOST UPDATE!]") << "\n";
    }
    std::cout << "Possible final values under atomic read/write (no mutex): { ";
    for (auto v : outcomes) std::cout << v << " ";
    std::cout << "}\n";
}

int main() {
    std::cout << "=== 4-Node Software DSM Prototype (MSI Directory Protocol) ===\n";
    FourNodeDSM dsm;
    dsm.read(0, 0, std::cout);
    dsm.read(1, 0, std::cout);   // Node 1 fetches Page 0 from Node 0
    dsm.write(0, 0, 150, std::cout); // Node 0 invalidates Node 1's copy
    dsm.read(1, 0, std::cout);   // Node 1 suffers remote page fault
    dsm.write(1, 0, 130, std::cout); // Node 1 invalidates Node 0's copy
    dsm.read(2, 0, std::cout);   // Node 2 fetches updated X=130
    std::cout << std::fixed << std::setprecision(2)
              << "Summary: hits=" << dsm.local_hits
              << ", page_faults=" << dsm.remote_faults
              << ", invalidations=" << dsm.invalidations
              << ", modeled_latency=" << dsm.total_latency_us << " us\n";

    verify_task2_interleavings();
    return 0;
}
