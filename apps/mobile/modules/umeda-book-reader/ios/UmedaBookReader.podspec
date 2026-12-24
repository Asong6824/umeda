Pod::Spec.new do |s|
  s.name           = 'UmedaBookReader'
  s.version        = '1.0.0'
  s.summary        = 'Native iOS PDFKit, streaming EPUB WKURLSchemeHandler, and single-file book store for Umeda'
  s.description    = 'File-native book cache, URLSession downloader with CryptoKit SHA-256, native PDFKit viewer, and random-access EPUB ZIP scheme handler.'
  s.author         = 'Umeda'
  s.license        = { :type => 'Apache-2.0', :file => '../../../../../LICENSE' }
  s.homepage       = 'https://github.com/makecindy/cindy'
  s.platforms      = {
    :ios => '16.4'
  }
  s.source         = { git: 'https://github.com/makecindy/cindy.git' }
  s.swift_version  = '5.9'
  s.frameworks     = 'PDFKit', 'WebKit', 'UIKit', 'CryptoKit'
  s.libraries      = 'compression'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
