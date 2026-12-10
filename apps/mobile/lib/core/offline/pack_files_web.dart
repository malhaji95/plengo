import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'package:web/web.dart' as web;

import 'pack_files.dart';

/// The pack file store of the web app (installed PWA or browser), or null when the browser offers no
/// IndexedDB or Web Crypto (e.g. some private windows): the app then stays online-only for packs.
Future<PackFileStore?> openNativePackFiles(String databaseKeyHex) => WebPackFiles.open();

/// Pack images in the browser's IndexedDB, encrypted with AES-256-GCM (spec §22.5, web variant).
///
/// The key is a Web Crypto key created **non-extractable** and kept in IndexedDB as a `CryptoKey`:
/// the page can encrypt and decrypt with it but no script can read its bytes, so copying the
/// database files out of the browser profile gives only ciphertext. As on Android and iOS this raises
/// the cost of extracting premium images; it cannot stop a determined user on their own device.
/// Record layout: `{iv: Uint8Array(12), data: ArrayBuffer}` under the file name.
class WebPackFiles implements PackFileStore {
  WebPackFiles._(this._db, this._key);

  static const _dbName = 'plengo-packs';
  static const _files = 'files';
  static const _meta = 'meta';
  static const _keyId = 'key';
  static const _prefix = 'idb:';

  final web.IDBDatabase _db;
  web.CryptoKey _key;
  bool _persistAsked = false;

  static Future<WebPackFiles?> open() async {
    try {
      final db = await _openDb();
      return WebPackFiles._(db, await _loadOrCreateKey(db));
    } catch (_) {
      return null;
    }
  }

  static Future<web.IDBDatabase> _openDb() async {
    final req = web.window.indexedDB.open(_dbName, 1);
    req.onupgradeneeded = ((web.Event _) {
      final db = req.result as web.IDBDatabase;
      if (!db.objectStoreNames.contains(_files)) db.createObjectStore(_files);
      if (!db.objectStoreNames.contains(_meta)) db.createObjectStore(_meta);
    }).toJS;
    return (await _done(req)) as web.IDBDatabase;
  }

  static Future<web.CryptoKey> _loadOrCreateKey(web.IDBDatabase db) async {
    final stored = await _done(_store(db, _meta, 'readonly').get(_keyId.toJS));
    if (stored != null && !stored.isUndefinedOrNull) return stored as web.CryptoKey;
    return _newKey(db);
  }

  static Future<web.CryptoKey> _newKey(web.IDBDatabase db) async {
    final algorithm = JSObject()
      ..setProperty('name'.toJS, 'AES-GCM'.toJS)
      ..setProperty('length'.toJS, 256.toJS);
    final key =
        (await web.window.crypto.subtle
                .generateKey(algorithm, false, <JSString>['encrypt'.toJS, 'decrypt'.toJS].toJS)
                .toDart)
            as web.CryptoKey;
    await _done(_store(db, _meta, 'readwrite').put(key, _keyId.toJS));
    return key;
  }

  static web.IDBObjectStore _store(web.IDBDatabase db, String name, String mode) =>
      db.transaction(name.toJS, mode).objectStore(name);

  /// An IndexedDB request as a future.
  static Future<JSAny?> _done(web.IDBRequest request) {
    final done = Completer<JSAny?>();
    request.onsuccess = ((web.Event _) {
      if (!done.isCompleted) done.complete(request.result);
    }).toJS;
    request.onerror = ((web.Event _) {
      if (!done.isCompleted) done.completeError(StateError('IndexedDB: ${request.error?.message}'));
    }).toJS;
    return done.future;
  }

  static JSObject _gcm(JSUint8Array iv) => JSObject()
    ..setProperty('name'.toJS, 'AES-GCM'.toJS)
    ..setProperty('iv'.toJS, iv);

  static String _name(String path) => path.startsWith(_prefix) ? path.substring(_prefix.length) : path;

  @override
  Future<String> write(String name, Uint8List bytes) async {
    _askPersistence();
    final iv = Uint8List(12).toJS;
    web.window.crypto.getRandomValues(iv);
    final data = (await web.window.crypto.subtle.encrypt(_gcm(iv), _key, bytes.toJS).toDart) as JSArrayBuffer;
    final record = JSObject()
      ..setProperty('iv'.toJS, iv)
      ..setProperty('data'.toJS, data);
    await _done(_store(_db, _files, 'readwrite').put(record, name.toJS));
    return '$_prefix$name';
  }

  @override
  Future<Uint8List?> read(String path) async {
    try {
      final stored = await _done(_store(_db, _files, 'readonly').get(_name(path).toJS));
      if (stored == null || stored.isUndefinedOrNull) return null;
      final record = stored as JSObject;
      final iv = record.getProperty<JSUint8Array>('iv'.toJS);
      final data = record.getProperty<JSArrayBuffer>('data'.toJS);
      final plain = (await web.window.crypto.subtle.decrypt(_gcm(iv), _key, data).toDart) as JSArrayBuffer;
      return plain.toDart.asUint8List();
    } catch (_) {
      return null; // missing, tampered with or written under an earlier key
    }
  }

  @override
  Future<void> delete(String path) async {
    await _done(_store(_db, _files, 'readwrite').delete(_name(path).toJS));
  }

  /// Logout and account deletion: every pack image goes, and so does the key (a fresh one is made
  /// for the next student on this browser).
  @override
  Future<void> deleteAll() async {
    await _done(_store(_db, _files, 'readwrite').clear());
    await _done(_store(_db, _meta, 'readwrite').clear());
    _key = await _newKey(_db);
  }

  /// Downloaded packs should survive storage pressure: browsers may evict "best effort" storage, so
  /// the first download asks for persistent storage (granted silently to installed apps in Chrome).
  void _askPersistence() {
    if (_persistAsked) return;
    _persistAsked = true;
    try {
      unawaited(web.window.navigator.storage.persist().toDart.then((_) {}, onError: (_) {}));
    } catch (_) {}
  }
}
