/**
 * legalLinks — 服务条款 / 隐私协议链接。Umeda 为个人自用终端，不指向 Cindy 官方域名。
 */

export interface LegalLinks {
  /** 服务条款 */
  termsOfService: string;
  /** 隐私协议 */
  privacyPolicy: string;
}

export const LEGAL_LINKS: LegalLinks = {
  termsOfService: '',
  privacyPolicy: '',
};
