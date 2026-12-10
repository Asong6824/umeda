// Integration tier: real production Apple bridge + Microsoft's SDK, not the JS mock.
// Bug: the ObjC distribution prevents a fresh native build (TLS failure / 404).
// Gap: speakerOnnxModule.test.ts only checks packing against a mocked native module.
// Minimum input: an Identity graph with one float32 [3] tensor. Protect real output,
// packed-byte rejection, failed replacement retaining old sessions, and unload/reload.
// Runtime is measured by speaker-onnx-native-smoke.mjs; compiler/SDK setup is separate.
// Keep the fixture outside modules/: test-only edits must not become native fingerprint inputs.
#import "CindySpeakerOnnxRuntime.h"
#include <onnxruntime_c_api.h>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

using Bytes = std::vector<uint8_t>;
void varint(Bytes &out, uint64_t value) {
  while (value > 127) { out.push_back((value & 127) | 128); value >>= 7; }
  out.push_back(value);
}
void integer(Bytes &out, int field, uint64_t value) { varint(out, field << 3); varint(out, value); }
void message(Bytes &out, int field, const Bytes &value) {
  varint(out, (field << 3) | 2); varint(out, value.size()); out.insert(out.end(), value.begin(), value.end());
}
void text(Bytes &out, int field, std::string value) { message(out, field, Bytes(value.begin(), value.end())); }
Bytes valueInfo(std::string name) {
  Bytes dim, shape, tensor, type, result;
  integer(dim, 1, 3); message(shape, 1, dim);
  integer(tensor, 1, 1); message(tensor, 2, shape); message(type, 1, tensor);
  text(result, 1, name); message(result, 2, type); return result;
}
void require(bool condition, const char *message) {
  if (!condition) throw std::runtime_error(message);
}
int main(int argc, char **argv) {
  @autoreleasepool {
    try {
      require(argc == 3, "expected fixture path and SDK version");
      require(std::string(OrtGetApiBase()->GetVersionString()) == argv[2], "wrong native SDK version");
      Bytes node, graph, opset, model;
      text(node, 1, "x"); text(node, 2, "y"); text(node, 4, "Identity");
      message(graph, 1, node); text(graph, 2, "CindyNativeSmoke");
      message(graph, 11, valueInfo("x")); message(graph, 12, valueInfo("y"));
      integer(opset, 2, 13); integer(model, 1, 8);
      message(model, 7, graph); message(model, 8, opset);
      std::ofstream fixture(argv[1], std::ios::binary);
      fixture.write(reinterpret_cast<const char *>(model.data()), model.size()); fixture.close();
      NSString *path = [NSString stringWithUTF8String:argv[1]];
      CindySpeakerOnnxRuntime *runtime = [CindySpeakerOnnxRuntime new];
      const float values[] = {1.5f, -2.75f, 0.0f};
      NSData *packed = [NSData dataWithBytes:values length:sizeof(values)];
      NSError *error = nil;
      auto run = [&](NSData *input) {
        error = nil;
        return [runtime runModel:@"vad" names:@[@"x"] dimensions:@[@[@3]] packedData:input error:&error];
      };
      require(run(packed) == nil && error != nil, "run before load must reject");
      error = nil;
      require([runtime loadModelsWithVADPath:path embeddingPath:path error:&error], "identity models must load");
      auto result = run(packed);
      require(result != nil && error == nil, "identity inference failed");
      require([result[@"y"][@"dims"] isEqual:@[@3]], "output dimensions changed");
      NSData *decoded = [[NSData alloc] initWithBase64EncodedString:result[@"y"][@"base64"] options:0];
      require([decoded isEqualToData:packed], "float32 output bytes changed");
      require(run([packed subdataWithRange:NSMakeRange(0, 8)]) == nil && error != nil, "short packed input must reject");
      NSMutableData *extra = [packed mutableCopy]; [extra appendData:packed];
      require(run(extra) == nil && error != nil, "trailing packed input must reject");
      error = nil;
      require(![runtime loadModelsWithVADPath:path embeddingPath:[path stringByAppendingString:@".missing"] error:&error],
        "missing replacement must reject");
      require(run(packed) != nil && error == nil, "failed replacement lost old sessions");
      [runtime unloadModels];
      require(run(packed) == nil && error != nil, "unload must remove old sessions");
      error = nil;
      require([runtime loadModelsWithVADPath:path embeddingPath:path error:&error], "reload must not be a stale no-op");
      require(run(packed) != nil && error == nil, "reloaded model must run");
      std::cout << "native SDK inference, byte boundaries, replacement and lifecycle passed\n";
      return 0;
    } catch (const std::exception &exception) {
      std::cerr << exception.what() << '\n'; return 1;
    }
  }
}
