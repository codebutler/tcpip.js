# Changelog

## [0.4.0](https://github.com/codebutler/tcpip.js/compare/@tcpip/dhcp-v0.3.0...@tcpip/dhcp-v0.4.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **dhcp:** accept DatagramTransport instead of NetworkStack

### Features

* **dhcp:** accept DatagramTransport instead of NetworkStack ([7ebf393](https://github.com/codebutler/tcpip.js/commit/7ebf39394d8b06dc4d8035888149c21468a6dbfe))
* **dhcp:** harden lease handling + v86 integration tests ([f60bd2f](https://github.com/codebutler/tcpip.js/commit/f60bd2f609fe6fc4f337b8655145864b442d5c8b))
* **dhcp:** harden lease handling + v86 integration tests ([b33b002](https://github.com/codebutler/tcpip.js/commit/b33b002d7ff59456eaa31e85469e280b0d47c527))


### Bug Fixes

* a lost route ends a connection, and one refused datagram fails alone ([e585659](https://github.com/codebutler/tcpip.js/commit/e5856599e7fcada19df63e1a707ddb6119974062))
* include disposable lib for declaration builds ([294f0cd](https://github.com/codebutler/tcpip.js/commit/294f0cdeeeb7ce22929997278f364436ad08e389))
* resolve type cycles and export tcpip types ([7ffee3b](https://github.com/codebutler/tcpip.js/commit/7ffee3b427742a73324caacbbff601ba489b4386))
* **tcpip:** own native loading, readiness, and stack disposal ([#1](https://github.com/codebutler/tcpip.js/issues/1)) ([db03c2b](https://github.com/codebutler/tcpip.js/commit/db03c2b13a0de4ddf87608f26748bc2bc0250489))
* types ([6ce8d4d](https://github.com/codebutler/tcpip.js/commit/6ce8d4de06fd9934678bed309ce9033626f615e2))
* types and lints ([6ed8111](https://github.com/codebutler/tcpip.js/commit/6ed81111bee7af554947d8c2a30edcd482b52284))
* **udp:** a datagram that cannot be sent fails alone ([3b507cd](https://github.com/codebutler/tcpip.js/commit/3b507cd43086ab7a68d0c9fabb0f74f062fb57f0))

## [0.3.0](https://github.com/chipmk/tcpip.js/compare/@tcpip/dhcp-v0.2.4...@tcpip/dhcp-v0.3.0) (2026-05-28)


### ⚠ BREAKING CHANGES

* **dhcp:** accept DatagramTransport instead of NetworkStack

### Features

* **dhcp:** accept DatagramTransport instead of NetworkStack ([7ebf393](https://github.com/chipmk/tcpip.js/commit/7ebf39394d8b06dc4d8035888149c21468a6dbfe))

## [0.2.4](https://github.com/chipmk/tcpip.js/compare/@tcpip/dhcp-v0.2.3...@tcpip/dhcp-v0.2.4) (2026-05-08)


### Features

* **dhcp:** harden lease handling + v86 integration tests ([f60bd2f](https://github.com/chipmk/tcpip.js/commit/f60bd2f609fe6fc4f337b8655145864b442d5c8b))
* **dhcp:** harden lease handling + v86 integration tests ([b33b002](https://github.com/chipmk/tcpip.js/commit/b33b002d7ff59456eaa31e85469e280b0d47c527))

## [0.2.3](https://github.com/chipmk/tcpip.js/compare/@tcpip/dhcp-v0.2.2...@tcpip/dhcp-v0.2.3) (2026-05-06)


### Bug Fixes

* include disposable lib for declaration builds ([294f0cd](https://github.com/chipmk/tcpip.js/commit/294f0cdeeeb7ce22929997278f364436ad08e389))
* resolve type cycles and export tcpip types ([7ffee3b](https://github.com/chipmk/tcpip.js/commit/7ffee3b427742a73324caacbbff601ba489b4386))
* types ([6ce8d4d](https://github.com/chipmk/tcpip.js/commit/6ce8d4de06fd9934678bed309ce9033626f615e2))
* types and lints ([6ed8111](https://github.com/chipmk/tcpip.js/commit/6ed81111bee7af554947d8c2a30edcd482b52284))
