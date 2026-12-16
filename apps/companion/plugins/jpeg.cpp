// holo-plugins: a window's picture as a JPEG (stb_image_write, public domain, fetched by build.mjs).
#define STB_IMAGE_WRITE_IMPLEMENTATION
#define STBI_WRITE_NO_STDIO
#if defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wmissing-field-initializers"
#pragma GCC diagnostic ignored "-Wunused-function"
#endif
#include "stb_image_write.h"
#if defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

#include <cstdint>
#include <string>
#include <vector>

namespace holo {

static void append(void *ctx, void *data, int size) { ((std::string *)ctx)->append((const char *)data, (size_t)size); }

bool encodeJpeg(const std::vector<uint8_t> &rgba, int width, int height, int quality, std::string &out) {
  if (width <= 0 || height <= 0 || rgba.size() < (size_t)width * (size_t)height * 4) return false;
  out.clear();
  return stbi_write_jpg_to_func(append, &out, width, height, 4, rgba.data(), quality) != 0;
}

}  // namespace holo
