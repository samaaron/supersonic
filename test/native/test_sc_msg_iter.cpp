/*
 * test_sc_msg_iter.cpp - scsynth's argument reader stays inside the message.
 *
 * Every command handler reads its arguments through sc_msg_iter, and the
 * message is a client's bytes. Its type tags say how many arguments follow and
 * what each is; the reader stops at whichever ends first, the tags or the
 * bytes. Each message here is held in a buffer of exactly its own size, so a
 * read past its end is a heap overflow under AddressSanitizer as well as a
 * wrong answer.
 */
#include <catch2/catch_test_macros.hpp>

#include "SC_Types.h"
#include "sc_msg_iter.h"

#include <cstdint>
#include <cstring>
#include <limits>
#include <memory>
#include <string>
#include <vector>

namespace {

int32_t bitsOf(float f) {
    int32_t i;
    std::memcpy(&i, &f, sizeof i);
    return i;
}

int64_t bitsOf(double d) {
    int64_t i;
    std::memcpy(&i, &d, sizeof i);
    return i;
}

// A message's argument part (type tags, then the data), written byte by byte.
class Args {
public:
    Args() = default;   // no type tags: a name, or bytes on their own
    explicit Args(const char* tags) { str(tags); }
    Args& i(int32_t v) { for (int k = 3; k >= 0; --k) mBytes.push_back(char(uint32_t(v) >> (8 * k))); return *this; }
    Args& h(int64_t v) { return i(int32_t(uint64_t(v) >> 32)).i(int32_t(uint64_t(v))); }
    Args& raw(const char* s, size_t n) { mBytes.insert(mBytes.end(), s, s + n); return *this; }
    Args& str(const char* s) {
        raw(s, std::strlen(s));
        do mBytes.push_back(0); while (mBytes.size() % 4 != 0);
        return *this;
    }
    // A copy on the heap of exactly the message's size.
    std::unique_ptr<char[]> exact() const {
        auto p = std::make_unique<char[]>(mBytes.size());
        std::memcpy(p.get(), mBytes.data(), mBytes.size());
        return p;
    }
    int size() const { return static_cast<int>(mBytes.size()); }
private:
    std::vector<char> mBytes;
};

} // namespace

TEST_CASE("sc_msg_iter: nothing remains once every tagged argument is read", "[sc_msg_iter]") {
    // One int tagged, two ints of data.
    const Args a = Args(",i").i(7).i(8);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.geti() == 7);
    CHECK(msg.remain() == 0);
    CHECK(msg.nextTag() == 0);
}

TEST_CASE("sc_msg_iter: nothing remains once the data runs out", "[sc_msg_iter]") {
    // Three ints tagged, one int of data.
    const Args a = Args(",iii").i(7);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.geti() == 7);
    CHECK(msg.remain() == 0);
    CHECK(msg.geti(-1) == -1);
}

TEST_CASE("sc_msg_iter: a value with too few bytes left is not read", "[sc_msg_iter]") {
    // An int tagged, two bytes of data.
    const Args a = Args(",i").raw("\x01\x02", 2);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.geti(-1) == -1);
    CHECK(msg.remain() == 0);
}

// A caller may read for as long as nextTag() names the type it wants:
// BufChannelCommand::InitChannels reads channel numbers that way. A read moves
// past its tag whether or not the value was there, so such a loop comes to the
// end of the tags. Each case tags three values and holds less than two.
TEST_CASE("sc_msg_iter: a read whose value the data does not hold still moves past its tag", "[sc_msg_iter]") {
    const auto readsUntilNoTag = [](const Args& a, void (*read)(sc_msg_iter&)) {
        auto bytes = a.exact();
        sc_msg_iter msg(a.size(), bytes.get());
        int reads = 0;
        while (msg.nextTag(0) != 0 && reads < 100) {
            read(msg);
            ++reads;
        }
        return reads;
    };
    const auto geti = [](sc_msg_iter& m) { (void)m.geti(); };
    const auto getf = [](sc_msg_iter& m) { (void)m.getf(); };
    const auto getd = [](sc_msg_iter& m) { (void)m.getd(); };
    const auto gett = [](sc_msg_iter& m) { (void)m.gett(); };
    // the data ends between two values
    CHECK(readsUntilNoTag(Args(",iii").i(7), geti) == 3);
    CHECK(readsUntilNoTag(Args(",fff").i(bitsOf(1.5f)), getf) == 3);
    CHECK(readsUntilNoTag(Args(",ddd").i(0).i(0), getd) == 3);
    CHECK(readsUntilNoTag(Args(",ttt").i(0).i(1), gett) == 3);
    // the data ends inside a value
    CHECK(readsUntilNoTag(Args(",iii").raw("\x01\x02", 2), geti) == 3);
    CHECK(readsUntilNoTag(Args(",fff").raw("\x01\x02", 2), getf) == 3);
    CHECK(readsUntilNoTag(Args(",ddd").i(0).raw("\x01\x02", 2), getd) == 3);
    CHECK(readsUntilNoTag(Args(",ttt").i(0).raw("\x01\x02", 2), gett) == 3);
    // no data at all
    CHECK(readsUntilNoTag(Args(",iii"), geti) == 3);
}

// A caller that saw an 's' tag uses the string without checking it, so a
// string the data does not hold reads as empty rather than as nothing.
TEST_CASE("sc_msg_iter: a string with no end inside the message reads as empty", "[sc_msg_iter]") {
    // A string tagged, four bytes of it and no terminator.
    const Args a = Args(",s").raw("abcd", 4);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    const char* s = msg.gets();
    REQUIRE(s != nullptr);
    CHECK(*s == 0);
    CHECK(msg.remain() == 0);
}

TEST_CASE("sc_msg_iter: a string tagged with no bytes left reads as empty", "[sc_msg_iter]") {
    // An int and a string tagged, only the int's bytes.
    const Args a = Args(",is").i(1000);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.geti() == 1000);
    REQUIRE(msg.nextTag() == 's');
    const int32* name = msg.gets4();
    REQUIRE(name != nullptr);
    CHECK(*name == 0);
    CHECK(msg.remain() == 0);
    CHECK(msg.gets() == nullptr);
}

// gets4 hands back a name that Hash and the name tables read a word at a time,
// up to the first word whose last byte is zero: the word holding the
// terminator must lie inside the message and be padded with zeros.
TEST_CASE("sc_msg_iter: a name whose padding is not zero reads as empty", "[sc_msg_iter]") {
    // A string and an int tagged; the string's word is "ab", its terminator
    // and an 'X' where the padding belongs.
    const Args a = Args(",si").raw("ab\0X", 4).i(5);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    const int32* name = msg.gets4();
    REQUIRE(name != nullptr);
    CHECK(*name == 0);
    CHECK(msg.geti() == 5);
}

TEST_CASE("sc_msg_iter: a name whose last word runs past the message reads as empty", "[sc_msg_iter]") {
    // A string tagged; "ab" and its terminator end the message one byte short
    // of a whole word.
    const Args a = Args(",s").raw("ab\0", 3);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    const int32* name = msg.gets4();
    REQUIRE(name != nullptr);
    CHECK(*name == 0);
    CHECK(msg.remain() == 0);
}

TEST_CASE("sc_msg_iter: a blob longer than the message is not read", "[sc_msg_iter]") {
    // A blob tagged, claiming 1000 bytes and carrying four.
    const Args a = Args(",b").i(1000).raw("abcd", 4);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.getbsize() == 0);
    msg.skipb();
    CHECK(msg.remain() == 0);
}

TEST_CASE("sc_msg_iter: type tags with no end inside the message carry no arguments", "[sc_msg_iter]") {
    const char tags[] = {',', 'i', 'i', 'i'};
    auto bytes = std::make_unique<char[]>(sizeof tags);
    std::memcpy(bytes.get(), tags, sizeof tags);
    sc_msg_iter msg(sizeof tags, bytes.get());
    CHECK(msg.remain() == 0);
    CHECK(msg.geti(-1) == -1);
}

TEST_CASE("sc_msg_iter: an empty message carries no arguments", "[sc_msg_iter]") {
    auto bytes = std::make_unique<char[]>(1);
    sc_msg_iter msg(0, bytes.get() + 1);
    CHECK(msg.remain() == 0);
    CHECK(msg.geti(-1) == -1);
}

TEST_CASE("sc_msg_iter: a well-formed message reads as before", "[sc_msg_iter]") {
    const Args a = Args(",isfb").i(42).str("amp").i(0x3e800000).i(3).raw("xyz\0", 4);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.geti() == 42);
    CHECK(std::string(msg.gets()) == "amp");
    CHECK(msg.getf() == 0.25f);
    REQUIRE(msg.getbsize() == 3);
    char blob[3];
    msg.getb(blob, sizeof blob);
    CHECK(std::memcmp(blob, "xyz", 3) == 0);
    CHECK(msg.remain() == 0);
}

TEST_CASE("sc_msg_iter: a float read as an int is held to the int's range", "[sc_msg_iter]") {
    const float nan = std::numeric_limits<float>::quiet_NaN();
    const Args a = Args(",ffff").i(bitsOf(1e20f)).i(bitsOf(-1e20f)).i(bitsOf(nan)).i(bitsOf(-7.9f));
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.geti() == std::numeric_limits<int32_t>::max());
    CHECK(msg.geti() == std::numeric_limits<int32_t>::min());
    CHECK(msg.geti() == 0);
    CHECK(msg.geti() == -7);
}

TEST_CASE("sc_msg_iter: a blob read as a number counts as one argument", "[sc_msg_iter]") {
    const Args a = Args(",bi").i(4).raw("abcd", 4).i(9);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    CHECK(msg.geti(-1) == -1);
    CHECK(msg.geti(-1) == 9);
    CHECK(msg.remain() == 0);
}

// Upstream's sc_msg_iter_test (testsuite/server/scsynth), which came with its
// byte-order rewrite: one argument of every type, each read back exactly as
// written.
TEST_CASE("sc_msg_iter: one argument of each type reads back exactly as written", "[sc_msg_iter]") {
    const int32_t int32Arg = 0x3E850B6B;
    const int64_t int64Arg = 0x5BE9EF51A69A5F8E;
    const float float32Arg = 3.141592f;
    const double float64Arg = 3.141592653589793;
    const int64_t timeTagArg = int64_t(0xEF3402F355A432E9);
    const char blob[51] = {
        char(0x3A), char(0xF7), char(0x92), char(0x1C), char(0xB5), char(0x08), char(0xE4), char(0x6D),
        char(0xA1), char(0x5F), char(0xCC), char(0x37), char(0x80), char(0x2B), char(0xD9), char(0x74),
        char(0x4E), char(0xA3), char(0x19), char(0xF0), char(0x66), char(0xBB), char(0x0D), char(0x95),
        char(0xC8), char(0x52), char(0x7E), char(0xE1), char(0x2A), char(0x9C), char(0x43), char(0xD6),
        char(0x8B), char(0x01), char(0xFA), char(0x35), char(0x6C), char(0xAE), char(0x59), char(0xC2),
        char(0x17), char(0xE8), char(0x90), char(0x4B), char(0xDD), char(0x23), char(0x7A), char(0xB4),
        char(0x6F), char(0x0E), char(0xC5)};

    const Args a = Args(",ihfdsbt")
                       .i(int32Arg)
                       .h(int64Arg)
                       .i(bitsOf(float32Arg))
                       .h(bitsOf(float64Arg))
                       .str("this is a string")
                       .i(sizeof blob)
                       .raw(blob, sizeof blob)
                       .raw("// A message's command name is read before any argument,", 1)   // the blob padded to the word
                       .h(timeTagArg);
    auto bytes = a.exact();
    sc_msg_iter msg(a.size(), bytes.get());
    REQUIRE(std::strlen(msg.tags) == 7);

    CHECK(msg.geti() == int32Arg);
    // sc_msg_iter has no reader for a 64-bit integer.
    REQUIRE(msg.nextTag() == 'h');
    CHECK(OSCint64(msg.rdpos) == int64Arg);
    msg.count++;
    msg.rdpos += 8;
    CHECK(msg.getf() == float32Arg);
    CHECK(msg.getd() == float64Arg);
    CHECK(std::string(msg.gets()) == "this is a string");
    REQUIRE(msg.getbsize() == sizeof blob);
    char out[64];
    msg.getb(out, sizeof out);
    CHECK(std::memcmp(out, blob, sizeof blob) == 0);
    CHECK(msg.gett() == timeTagArg);
    CHECK(msg.remain() == 0);
    CHECK(msg.nextTag() == 0);
}

// A message's command name is read before any argument, by the dispatcher
// rather than the iterator, from a client's bytes: it must end inside the
// message, padded with zeros to the word, or there is no name at all.
TEST_CASE("command name: a padded name inside the message has its padded length", "[sc_msg_iter]") {
    const Args a = Args("/b_alloc").i(1);
    auto bytes = a.exact();
    CHECK(OSCstrlenWithin(bytes.get(), a.size()) == 12);
}

TEST_CASE("command name: a name with no end inside the message has no length", "[sc_msg_iter]") {
    // "/b_f" fills the message exactly; no terminator anywhere in it.
    const Args a = Args().raw("/b_f", 4);
    auto bytes = a.exact();
    CHECK(OSCstrlenWithin(bytes.get(), a.size()) == 0);
}

TEST_CASE("command name: a name whose last word runs past the message has no length", "[sc_msg_iter]") {
    // "/b" and its terminator end the message one byte short of a whole word.
    const Args a = Args().raw("/b\0", 3);
    auto bytes = a.exact();
    CHECK(OSCstrlenWithin(bytes.get(), a.size()) == 0);
}

TEST_CASE("command name: a name whose padding is not zero has no length", "[sc_msg_iter]") {
    const Args a = Args().raw("/b\0X", 4);
    auto bytes = a.exact();
    CHECK(OSCstrlenWithin(bytes.get(), a.size()) == 0);
}

TEST_CASE("command name: an empty message has no name", "[sc_msg_iter]") {
    char none = 0;
    CHECK(OSCstrlenWithin(&none, 0) == 0);
}
