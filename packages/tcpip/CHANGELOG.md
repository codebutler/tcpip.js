# Changelog

## [0.5.0](https://github.com/codebutler/tcpip.js/compare/tcpip-v0.4.0...tcpip-v0.5.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **tcpip:** namespaced apis (tcp, udp, ping, interfaces)

### Features

* ping ([e8acda3](https://github.com/codebutler/tcpip.js/commit/e8acda3173565e23ec82ff68100b1a8721471f42))
* **tcpip:** a TCP connection can be broken off ([59a941d](https://github.com/codebutler/tcpip.js/commit/59a941d901e86e0f9c4cc4877987d6bc310ff0fa))
* **tcpip:** namespaced apis (tcp, udp, ping, interfaces) ([fbb53b4](https://github.com/codebutler/tcpip.js/commit/fbb53b4b6f2eeadaa1bfb9d4ea5245ac8616d351))
* **tcpip:** support graceful tcp write shutdown ([c2ce56b](https://github.com/codebutler/tcpip.js/commit/c2ce56b74bf29d6b03fac162480f112f3be5a0e9))
* v86 integration tests ([afff321](https://github.com/codebutler/tcpip.js/commit/afff3210736775058de44d7533004e7790543213))
* v86 integration tests ([62b9d8a](https://github.com/codebutler/tcpip.js/commit/62b9d8a0886b990257ca0c55f26e878fb4540d26))


### Bug Fixes

* a lost route ends a connection, and one refused datagram fails alone ([e585659](https://github.com/codebutler/tcpip.js/commit/e5856599e7fcada19df63e1a707ddb6119974062))
* correct TCP_MSS and enqueue buffer logic for inbound backpressure ([4d34e30](https://github.com/codebutler/tcpip.js/commit/4d34e30812177ce09b6e6e57644cc3d5f04586aa))
* include disposable lib for declaration builds ([294f0cd](https://github.com/codebutler/tcpip.js/commit/294f0cdeeeb7ce22929997278f364436ad08e389))
* resolve type cycles and export tcpip types ([7ffee3b](https://github.com/codebutler/tcpip.js/commit/7ffee3b427742a73324caacbbff601ba489b4386))
* **tcpip:** a bridge answers a ping ([#9](https://github.com/codebutler/tcpip.js/issues/9)) ([d14d6ea](https://github.com/codebutler/tcpip.js/commit/d14d6ea08dd94c4c225dbcea036aa5f5b705515a))
* **tcpip:** a connection whose route is gone fails in the end ([6ca508c](https://github.com/codebutler/tcpip.js/commit/6ca508c3d44b29afe9a450f0beb3dfb12486a1f5))
* **tcpip:** a packet of several parts is sent and received whole ([8f2a2b2](https://github.com/codebutler/tcpip.js/commit/8f2a2b24f3674482d44e89cb300a10dae96e88dc))
* **tcpip:** a packet of several parts is sent and received whole ([4dba8f0](https://github.com/codebutler/tcpip.js/commit/4dba8f08af833686fb5d6482192bb2393db25560))
* **tcpip:** a stack made anew connects at once ([330149e](https://github.com/codebutler/tcpip.js/commit/330149e92c2ad5936ee26fb0d3c1e515f9bcbb20))
* **tcpip:** a stack made anew connects at once ([698cc42](https://github.com/codebutler/tcpip.js/commit/698cc429cd59da127066da2a511247289072b1b4))
* **tcpip:** allow piping into tcp writable streams ([dcc41bc](https://github.com/codebutler/tcpip.js/commit/dcc41bc2ba5505f1d8a6b9456d3e2f3005e1e8d5))
* **tcpip:** an end that is done sending still gets its answer ([2091726](https://github.com/codebutler/tcpip.js/commit/209172657b72efc8051e73a68df1c21ce92ccee7))
* **tcpip:** an end that is done sending still gets its answer ([27ee3b5](https://github.com/codebutler/tcpip.js/commit/27ee3b5dbfe0bf3063aed4a24720cb4a3b335239))
* **tcpip:** bytes are sent once, and listeners can be closed ([36c026c](https://github.com/codebutler/tcpip.js/commit/36c026ccbf17c052abd508f6d9e5efa9c113f329))
* **tcpip:** bytes are sent once, and listeners can be closed ([e6c67f3](https://github.com/codebutler/tcpip.js/commit/e6c67f3f896e5f59c62d21bbc6ffea2db25d9783))
* **tcpip:** connections keep their own number ([0e6a247](https://github.com/codebutler/tcpip.js/commit/0e6a2478b7e0d94020ab38d337c5df2c3e661bac))
* **tcpip:** connections keep their own number ([4485c77](https://github.com/codebutler/tcpip.js/commit/4485c777f58afa665f02eac445bc4c5e4e0c9c78))
* **tcpip:** own native loading, readiness, and stack disposal ([#1](https://github.com/codebutler/tcpip.js/issues/1)) ([db03c2b](https://github.com/codebutler/tcpip.js/commit/db03c2b13a0de4ddf87608f26748bc2bc0250489))
* **tcpip:** packets and frames give their memory back ([54f5c67](https://github.com/codebutler/tcpip.js/commit/54f5c67ea6bf47bd75fd7890bf49da25df7834d3))
* **tcpip:** room for every connection, and attempts that can be given up ([76197c9](https://github.com/codebutler/tcpip.js/commit/76197c93b3251905b2fa37e8b2efea9209f43508))
* **tcpip:** room for every connection, and attempts that can be given up ([9af7f34](https://github.com/codebutler/tcpip.js/commit/9af7f342b1ee26b4dd74836afe5f1b2dc98bcc31))
* **tcpip:** run lwIP's loop when it has work, not every 100 ms ([#3](https://github.com/codebutler/tcpip.js/issues/3)) ([67700af](https://github.com/codebutler/tcpip.js/commit/67700af11669ba4e30f69fc3c1567dc02eb206d2))
* **tcp:** register accepted connections before yielding ([35dbc7a](https://github.com/codebutler/tcpip.js/commit/35dbc7a4d773f9daaf0056ac25c1f1d0c7ae692a))
* **tcp:** register accepted connections before yielding ([f46614d](https://github.com/codebutler/tcpip.js/commit/f46614d292648ffb06d3168cd5047313698b1045))
* types and lints ([6ed8111](https://github.com/codebutler/tcpip.js/commit/6ed81111bee7af554947d8c2a30edcd482b52284))
* **udp:** a datagram that cannot be sent fails alone ([3b507cd](https://github.com/codebutler/tcpip.js/commit/3b507cd43086ab7a68d0c9fabb0f74f062fb57f0))

## [0.4.0](https://github.com/chipmk/tcpip.js/compare/tcpip-v0.3.6...tcpip-v0.4.0) (2026-05-28)


### ⚠ BREAKING CHANGES

* **tcpip:** namespaced apis (tcp, udp, ping, interfaces)

### Features

* **tcpip:** namespaced apis (tcp, udp, ping, interfaces) ([fbb53b4](https://github.com/chipmk/tcpip.js/commit/fbb53b4b6f2eeadaa1bfb9d4ea5245ac8616d351))

## [0.3.6](https://github.com/chipmk/tcpip.js/compare/tcpip-v0.3.5...tcpip-v0.3.6) (2026-05-16)


### Features

* ping ([e8acda3](https://github.com/chipmk/tcpip.js/commit/e8acda3173565e23ec82ff68100b1a8721471f42))


### Bug Fixes

* **tcp:** register accepted connections before yielding ([35dbc7a](https://github.com/chipmk/tcpip.js/commit/35dbc7a4d773f9daaf0056ac25c1f1d0c7ae692a))
* **tcp:** register accepted connections before yielding ([f46614d](https://github.com/chipmk/tcpip.js/commit/f46614d292648ffb06d3168cd5047313698b1045))

## [0.3.5](https://github.com/chipmk/tcpip.js/compare/tcpip-v0.3.4...tcpip-v0.3.5) (2026-05-08)


### Features

* **tcpip:** support graceful tcp write shutdown ([c2ce56b](https://github.com/chipmk/tcpip.js/commit/c2ce56b74bf29d6b03fac162480f112f3be5a0e9))


### Bug Fixes

* **tcpip:** allow piping into tcp writable streams ([dcc41bc](https://github.com/chipmk/tcpip.js/commit/dcc41bc2ba5505f1d8a6b9456d3e2f3005e1e8d5))

## [0.3.4](https://github.com/chipmk/tcpip.js/compare/tcpip-v0.3.3...tcpip-v0.3.4) (2026-05-06)


### Features

* v86 integration tests ([afff321](https://github.com/chipmk/tcpip.js/commit/afff3210736775058de44d7533004e7790543213))
* v86 integration tests ([62b9d8a](https://github.com/chipmk/tcpip.js/commit/62b9d8a0886b990257ca0c55f26e878fb4540d26))


### Bug Fixes

* correct TCP_MSS and enqueue buffer logic for inbound backpressure ([4d34e30](https://github.com/chipmk/tcpip.js/commit/4d34e30812177ce09b6e6e57644cc3d5f04586aa))
* include disposable lib for declaration builds ([294f0cd](https://github.com/chipmk/tcpip.js/commit/294f0cdeeeb7ce22929997278f364436ad08e389))
* resolve type cycles and export tcpip types ([7ffee3b](https://github.com/chipmk/tcpip.js/commit/7ffee3b427742a73324caacbbff601ba489b4386))
* types and lints ([6ed8111](https://github.com/chipmk/tcpip.js/commit/6ed81111bee7af554947d8c2a30edcd482b52284))
