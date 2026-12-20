/** Desktop 兼容入口；附件引用契约的唯一实现位于 @umeda/device-link。 */
export {
  ATTACH_OSS_SCHEME,
  buildAttachmentOssRef,
  buildLegacyAttachmentOssRef,
  isAttachmentOssRef,
  isValidAttachmentIntegrity,
  LEGACY_ATTACH_OSS_SCHEME,
  parseAttachmentOssRef,
} from '@umeda/device-link';
export type { AttachmentIntegrity, AttachmentOssRef } from '@umeda/device-link';
