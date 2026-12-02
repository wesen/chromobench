// chromobench-libraw (CHB-051): LibRaw 0.22.1, natively and on every core, for the Mac app. The engine worker's
// NativeLibRawDecoder (packages/ingest/src/libraw/native.ts) asks for it through the app; it does what the
// WebAssembly LibRawDecoder does (packages/ingest/src/libraw/adapter.ts) with the same LibRaw version and settings.
//
//   chromobench-libraw photo|scan|info  < file bytes  > reply
//
// photo: LibRaw's demosaic as adapter.ts photo(): raw camera colour, unit multipliers, no auto-brightness, gamma
//        1/1, 16 bit, no maximum adjustment, highlights clipped, AHD (user_qual 3); the image is dcraw_make_mem_image's.
// scan:  the stored sensor buffer (raw_image), else the 4- or 3-component image (adapter.ts scan()).
// info:  the header only.
//
// Reply: "CBLR", u32 version (1), u32 header length, the header (JSON: every value adapter.ts infoOf reads, and the
// image's shape; space-padded so the image starts at a multiple of 8), then the image (16-bit samples, the machine's byte order). On failure: exit code 2 and one line of
// JSON on stderr: {"code": <LibRaw error>, "message": "..."}. OpenMP threads: OMP_NUM_THREADS, else every core.

#include <libraw/libraw.h>

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include <unistd.h>
#include <chrono>
#include <cstdlib>

#ifdef _OPENMP
#include <omp.h>
#endif

namespace {

std::string esc(const char* s) {
  std::string o = "\"";
  for (const char* p = s; *p; ++p) {
    unsigned char c = static_cast<unsigned char>(*p);
    if (c == '"' || c == '\\') { o += '\\'; o += static_cast<char>(c); }
    else if (c < 0x20) { char b[8]; std::snprintf(b, sizeof b, "\\u%04x", c); o += b; }
    else o += static_cast<char>(c);
  }
  return o + "\"";
}

std::string num(double v) {
  char b[40];
  std::snprintf(b, sizeof b, "%.17g", v);
  return b;
}

template <typename T> std::string arr(const T* v, int n) {
  std::string o = "[";
  for (int i = 0; i < n; ++i) { if (i) o += ','; o += num(static_cast<double>(v[i])); }
  return o + "]";
}

// CHROMOBENCH_LIBRAW_TIMINGS=1: each stage's time on stderr
const bool timings = std::getenv("CHROMOBENCH_LIBRAW_TIMINGS") != nullptr;
auto t0 = std::chrono::steady_clock::now();
void mark(const char* stage) {
  if (!timings) return;
  auto t = std::chrono::steady_clock::now();
  std::fprintf(stderr, "%s %.0f ms\n", stage, std::chrono::duration<double, std::milli>(t - t0).count());
  t0 = t;
}

int fail(int code, const std::string& message) {
  std::fprintf(stderr, "{\"code\":%d,\"message\":%s}\n", code, esc(message.c_str()).c_str());
  return 2;
}

bool writeAll(const void* data, size_t n) {
  const char* p = static_cast<const char*>(data);
  while (n) {
    ssize_t k = ::write(STDOUT_FILENO, p, n);
    if (k <= 0) return false;
    p += k;
    n -= static_cast<size_t>(k);
  }
  return true;
}

void put32(std::vector<char>& out, uint32_t v) {
  for (int i = 0; i < 4; ++i) out.push_back(static_cast<char>((v >> (8 * i)) & 0xff));
}

}  // namespace

int main(int argc, char** argv) {
  const std::string mode = argc > 1 ? argv[1] : "";
  if (mode != "photo" && mode != "scan" && mode != "info") return fail(-1, "usage: chromobench-libraw photo|scan|info < file");

  std::vector<unsigned char> bytes;
  {
    unsigned char buf[1 << 16];
    ssize_t k;
    while ((k = ::read(STDIN_FILENO, buf, sizeof buf)) > 0) bytes.insert(bytes.end(), buf, buf + k);
    if (k < 0) return fail(-1, "cannot read the file from stdin");
  }
  if (bytes.empty()) return fail(-1, "Cannot open an empty camera-raw buffer");
  mark("read");

  LibRaw lr;
  int rc = lr.open_buffer(bytes.data(), bytes.size());
  if (rc != LIBRAW_SUCCESS) return fail(rc, libraw_strerror(rc));
  mark("open");
  rc = lr.unpack();
  if (rc != LIBRAW_SUCCESS) return fail(rc, libraw_strerror(rc));
  mark("unpack");

  // every value adapter.ts infoOf reads, after unpack, before processing (as the WebAssembly path reads them)
  const libraw_data_t& d = lr.imgdata;
  std::string h = "{";
  h += "\"libraw\":" + esc(LibRaw::version());
  h += ",\"make\":" + esc(d.idata.make) + ",\"model\":" + esc(d.idata.model);
  h += ",\"iso\":" + num(d.other.iso_speed) + ",\"shutter\":" + num(d.other.shutter) + ",\"aperture\":" + num(d.other.aperture);
  h += ",\"filters\":" + num(static_cast<double>(d.idata.filters));
  int colorMap[256];
  for (int r = 0; r < 16; ++r) for (int c = 0; c < 16; ++c) colorMap[r * 16 + c] = lr.COLOR(r, c);
  h += ",\"color16\":" + arr(colorMap, 256);
  h += ",\"rawWidth\":" + num(d.sizes.raw_width) + ",\"rawHeight\":" + num(d.sizes.raw_height) + ",\"rawPitch\":" + num(d.sizes.raw_pitch);
  h += ",\"leftMargin\":" + num(d.sizes.left_margin) + ",\"topMargin\":" + num(d.sizes.top_margin);
  h += ",\"width\":" + num(d.sizes.width) + ",\"height\":" + num(d.sizes.height) + ",\"flip\":" + num(d.sizes.flip);
  h += ",\"black\":" + num(d.color.black);
  const int cbn = 6 + (d.color.cblack[4] * d.color.cblack[5] <= 64 ? static_cast<int>(d.color.cblack[4] * d.color.cblack[5]) : 0);
  h += ",\"cblack\":" + arr(d.color.cblack, cbn);
  h += ",\"maximum\":" + num(d.color.maximum);
  h += ",\"linearMax\":" + arr(d.color.linear_max, 4);
  h += ",\"camMul\":" + arr(d.color.cam_mul, 4) + ",\"preMul\":" + arr(d.color.pre_mul, 4);
  h += ",\"camXyz\":[" + arr(d.color.cam_xyz[0], 3) + "," + arr(d.color.cam_xyz[1], 3) + "," + arr(d.color.cam_xyz[2], 3) + "]";
#ifdef _OPENMP
  h += ",\"threads\":" + num(omp_get_max_threads());
#else
  h += ",\"threads\":1";
#endif

  const void* image = nullptr;
  size_t imageBytes = 0;
  libraw_processed_image_t* mem = nullptr;
  std::vector<uint16_t> tight;
  if (mode == "photo") {
    libraw_output_params_t& p = lr.imgdata.params;
    p.output_color = 0;
    for (int i = 0; i < 4; ++i) p.user_mul[i] = 1;
    p.no_auto_bright = 1;
    p.gamm[0] = 1;
    p.gamm[1] = 1;
    p.output_bps = 16;
    p.adjust_maximum_thr = 0;
    p.highlight = 0;
    p.user_qual = 3;
    rc = lr.dcraw_process();
    if (rc != LIBRAW_SUCCESS) return fail(rc, libraw_strerror(rc));
    mark("dcraw_process");
    int err = 0;
    mem = lr.dcraw_make_mem_image(&err);
    if (!mem) return fail(err, libraw_strerror(err));
    mark("make_mem_image");
    h += ",\"image\":{\"kind\":\"mem\",\"width\":" + num(mem->width) + ",\"height\":" + num(mem->height) + ",\"colors\":" + num(mem->colors) + ",\"bits\":" + num(mem->bits) + "}";
    image = mem->data;
    imageBytes = mem->data_size;
  } else if (mode == "scan") {
    // as the wrapper's readRawPixels: raw_height rows of raw_width × components samples, without the row padding
    const unsigned W = d.sizes.raw_width, H = d.sizes.raw_height, pitch = d.sizes.raw_pitch;
    const uint16_t* src = nullptr;
    int comps = 0;
    const char* kind = "none";
    if (d.rawdata.raw_image) { src = d.rawdata.raw_image; comps = 1; kind = "raw"; }
    else if (d.rawdata.color4_image) { src = &d.rawdata.color4_image[0][0]; comps = 4; kind = "color4"; }
    else if (d.rawdata.color3_image) { src = &d.rawdata.color3_image[0][0]; comps = 3; kind = "color3"; }
    if (src) {
      const size_t row = static_cast<size_t>(W) * comps;
      const size_t stride = pitch ? pitch / sizeof(uint16_t) : row;
      if (stride < row) return fail(-1, "raw pitch too small");
      if (stride == row) { image = src; imageBytes = row * H * sizeof(uint16_t); }
      else {
        tight.resize(row * H);
        for (unsigned y = 0; y < H; ++y) std::memcpy(&tight[y * row], src + y * stride, row * sizeof(uint16_t));
        image = tight.data();
        imageBytes = tight.size() * sizeof(uint16_t);
      }
    }
    h += std::string(",\"image\":{\"kind\":\"") + kind + "\",\"width\":" + num(W) + ",\"height\":" + num(H) + ",\"colors\":" + num(comps) + ",\"bits\":16}";
  }
  h += "}";
  // the image starts 8-byte aligned (16-bit views over the reply need no copy): pad the JSON with spaces
  while ((12 + h.size()) % 8) h += ' ';

  std::vector<char> head = {'C', 'B', 'L', 'R'};
  put32(head, 1);
  put32(head, static_cast<uint32_t>(h.size()));
  head.insert(head.end(), h.begin(), h.end());
  const bool ok = writeAll(head.data(), head.size()) && (!imageBytes || writeAll(image, imageBytes));
  mark("write");
  if (mem) LibRaw::dcraw_clear_mem(mem);
  return ok ? 0 : fail(-1, "cannot write the reply");
}
