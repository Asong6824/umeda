#import "UmedaSpeakerOnnxRuntime.h"
#include <onnxruntime_cxx_api.h>
#include <cstring>
#include <limits>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
struct RuntimeState {
  std::unique_ptr<Ort::Env> env;
  std::map<std::string, std::unique_ptr<Ort::Session>> sessions;
  std::map<std::string, std::string> paths;
};

void reportError(NSError **error, const std::exception &exception) {
  if (error) {
    *error = [NSError errorWithDomain:@"com.umedamaker.speakeronnx" code:1
      userInfo:@{NSLocalizedDescriptionKey: [NSString stringWithUTF8String:exception.what()] ?: @"ONNX inference failed"}];
  }
}
}

@implementation UmedaSpeakerOnnxRuntime {
  std::unique_ptr<RuntimeState> _state;
}

- (instancetype)init {
  if ((self = [super init])) _state = std::make_unique<RuntimeState>();
  return self;
}

- (BOOL)loadModelsWithVADPath:(NSString *)vadPath embeddingPath:(NSString *)embeddingPath error:(NSError **)error {
  try {
    const std::map<std::string, std::string> wanted = {{"vad", vadPath.UTF8String}, {"embedding", embeddingPath.UTF8String}};
    if (wanted == _state->paths) return YES;
    if (!_state->env) _state->env = std::make_unique<Ort::Env>(ORT_LOGGING_LEVEL_WARNING, "UmedaSpeakerOnnx");
    std::map<std::string, std::unique_ptr<Ort::Session>> next;
    for (const auto &[name, path] : wanted) {
      Ort::SessionOptions options;
      options.SetIntraOpNumThreads(1);
      next[name] = std::make_unique<Ort::Session>(*_state->env, path.c_str(), options);
    }
    // Failed replacement leaves both old sessions and their identity intact.
    _state->sessions.swap(next);
    _state->paths = wanted;
    return YES;
  } catch (const std::exception &exception) {
    reportError(error, exception);
    return NO;
  }
}

- (void)unloadModels {
  _state->sessions.clear();
  _state->paths.clear();
}

- (NSDictionary<NSString *, NSDictionary<NSString *, id> *> *)runModel:(NSString *)model
    names:(NSArray<NSString *> *)names dimensions:(NSArray<NSArray<NSNumber *> *> *)dimensions
    packedData:(NSData *)packedData error:(NSError **)error {
  try {
    auto found = _state->sessions.find(model.UTF8String);
    if (found == _state->sessions.end()) throw std::runtime_error("model " + std::string(model.UTF8String) + " is not loaded");
    if (names.count != dimensions.count) throw std::runtime_error("names and dims differ in length");
    Ort::MemoryInfo memory = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    std::vector<std::vector<float>> buffers;
    std::vector<Ort::Value> inputs;
    std::vector<const char *> inputNames;
    buffers.reserve(names.count);
    inputs.reserve(names.count);
    inputNames.reserve(names.count);
    size_t offset = 0;
    for (NSUInteger index = 0; index < names.count; ++index) {
      std::vector<int64_t> shape;
      size_t count = 1;
      for (NSNumber *dimension in dimensions[index]) {
        const int64_t value = dimension.longLongValue;
        if (value < 0 || (value && count > std::numeric_limits<size_t>::max() / value))
          throw std::runtime_error("invalid tensor shape");
        count *= static_cast<size_t>(value);
        shape.push_back(value);
      }
      if (count > (packedData.length - offset) / sizeof(float))
        throw std::runtime_error("input " + std::string(names[index].UTF8String) + " exceeds the packed data");
      const size_t bytes = count * sizeof(float);
      buffers.emplace_back(count);
      if (bytes) std::memcpy(buffers.back().data(), static_cast<const uint8_t *>(packedData.bytes) + offset, bytes);
      inputs.push_back(Ort::Value::CreateTensor<float>(memory, buffers.back().data(), count, shape.data(), shape.size()));
      inputNames.push_back(names[index].UTF8String);
      offset += bytes;
    }
    if (offset != packedData.length) throw std::runtime_error("packed data has trailing bytes");
    Ort::AllocatorWithDefaultOptions allocator;
    std::vector<Ort::AllocatedStringPtr> outputStorage;
    std::vector<const char *> outputNames;
    const size_t outputCount = found->second->GetOutputCount();
    for (size_t index = 0; index < outputCount; ++index) {
      outputStorage.push_back(found->second->GetOutputNameAllocated(index, allocator));
      outputNames.push_back(outputStorage.back().get());
    }
    auto outputs = found->second->Run(Ort::RunOptions{nullptr}, inputNames.data(), inputs.data(), inputs.size(),
      outputNames.data(), outputNames.size());
    NSMutableDictionary *result = [NSMutableDictionary dictionary];
    for (size_t index = 0; index < outputs.size(); ++index) {
      auto info = outputs[index].GetTensorTypeAndShapeInfo();
      NSMutableArray *shape = [NSMutableArray array];
      for (int64_t dimension : info.GetShape()) [shape addObject:@(dimension)];
      // Match ORTValue.tensorData: return the numeric tensor's actual bytes, not a cast/copy of values.
      NSData *data = [NSData dataWithBytes:outputs[index].GetTensorRawData() length:outputs[index].GetTensorSizeInBytes()];
      result[[NSString stringWithUTF8String:outputNames[index]]] = @{@"dims": shape, @"base64": [data base64EncodedStringWithOptions:0]};
    }
    return result;
  } catch (const std::exception &exception) {
    reportError(error, exception);
    return nil;
  }
}
@end
