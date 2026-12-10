#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Thin Apple bridge to Microsoft's C/C++ runtime. Calls are serialized by the Expo module.
@interface CindySpeakerOnnxRuntime : NSObject
- (BOOL)loadModelsWithVADPath:(NSString *)vadPath
               embeddingPath:(NSString *)embeddingPath
                       error:(NSError * _Nullable * _Nullable)error;
- (void)unloadModels;
- (nullable NSDictionary<NSString *, NSDictionary<NSString *, id> *> *)runModel:(NSString *)model
    names:(NSArray<NSString *> *)names
    dimensions:(NSArray<NSArray<NSNumber *> *> *)dimensions
    packedData:(NSData *)packedData
    error:(NSError * _Nullable * _Nullable)error;
@end

NS_ASSUME_NONNULL_END
