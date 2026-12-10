// The platform's pack file store: encrypted files on Android and iOS, encrypted IndexedDB records on
// web (spec §22.8, owner decision: offline packs on the web app too).
export 'pack_files_stub.dart'
    if (dart.library.io) 'pack_files_io.dart'
    if (dart.library.js_interop) 'pack_files_web.dart';
