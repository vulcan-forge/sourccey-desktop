import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('publisher', Path(__file__).resolve().parents[2] / 'scripts/release/publish-spaces.py')
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


class Store:
    class exceptions:
        class NoSuchKey(Exception):
            pass

    def __init__(self):
        self.objects, self.writes = {}, []
        self.fail = None

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            raise self.exceptions.NoSuchKey()
        return {'Body': io.BytesIO(self.objects[Key])}

    def put_object(self, Bucket, Key, Body, **kwargs):
        if self.fail and self.fail in Key:
            raise OSError('upload interrupted')
        self.objects[Key] = Body.read() if hasattr(Body, 'read') else Body
        self.writes.append((Key, kwargs))

    def copy_object(self, Bucket, Key, CopySource, **kwargs):
        self.put_object(Bucket=Bucket, Key=Key, Body=self.objects[CopySource['Key']], **kwargs)


def bundle(root, version='1.2.3'):
    root.mkdir(exist_ok=True)
    hashes, platforms = {}, {}
    for platform in publisher.PLATFORMS:
        suffix = publisher.DOWNLOAD_TARGETS.get(platform, {'suffix': '.AppImage'})['suffix']
        name = platform + suffix
        for filename, data in [(name, ('artifact-' + version).encode()), (name + '.sig', b'signature')]:
            (root / filename).write_bytes(data)
            hashes[filename] = hashlib.sha256(data).hexdigest()
        platforms[platform] = {'url': publisher.STORAGE['base_url'] + 'v' + version + '/' + name, 'signature': 'signature'}
    manifest = {'version': version, 'platforms': platforms}
    (root / 'latest.json').write_text(json.dumps(manifest))
    downloads = {platform: {'url': platforms[platform]['url'], 'latestUrl': publisher.STORAGE['base_url'] + 'latest/' + target['alias'],
                            'sha256': hashes[platform + target['suffix']]} for platform, target in publisher.DOWNLOAD_TARGETS.items()}
    (root / 'downloads.json').write_text(json.dumps({'version': version, 'downloads': downloads}))
    (root / 'SHA256SUMS').write_text(''.join(f'{value}  {key}\n' for key, value in hashes.items()))
    return root


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.store = Store()
        self.release = bundle(self.root / 'release')
        self.verify = lambda artifact, signature: None

    def tearDown(self):
        self.temp.cleanup()

    def publish(self, latest=False, version='1.2.3', folder=None):
        return publisher.publish(self.store, folder or self.release, 'v' + version, latest, self.verify)

    def test_stage_never_promotes_and_promotion_is_last(self):
        self.publish()
        prefix = publisher.STORAGE['prefix']
        self.assertNotIn(prefix + 'latest.json', self.store.objects)
        self.publish(True)
        self.assertEqual(self.store.writes[-1][0], prefix + 'latest.json')
        self.assertIn('no-cache', self.store.writes[-1][1]['CacheControl'])
        self.assertTrue(all(key.startswith(prefix) for key in self.store.objects))

    def test_interrupted_upload_leaves_stable_feed_unchanged_and_can_resume(self):
        self.store.fail = 'darwin'
        with self.assertRaises(OSError):
            self.publish(True)
        self.assertNotIn(publisher.STORAGE['prefix'] + 'latest.json', self.store.objects)
        self.store.fail = None
        self.assertTrue(self.publish(True)['is_latest'])

    def test_identical_tag_retries_and_conflicting_bytes_are_rejected_before_writes(self):
        self.publish()
        writes = len(self.store.writes)
        self.publish()
        self.assertEqual(len(self.store.writes), writes)
        key = publisher.STORAGE['prefix'] + 'v1.2.3/latest.json'
        self.store.objects[key] = b'conflict'
        with self.assertRaisesRegex(ValueError, 'different bytes'):
            self.publish(True)
        self.assertEqual(len(self.store.writes), writes)

    def test_older_completion_cannot_downgrade_stable(self):
        self.publish(True)
        older = bundle(self.root / 'older', '1.2.2')
        self.assertEqual(self.publish(True, '1.2.2', older)['latest_status'], 'newer_exists')
        self.assertEqual(json.loads(self.store.objects[publisher.STORAGE['prefix'] + 'latest.json'])['version'], '1.2.3')

    def test_prerelease_cannot_promote(self):
        candidate = bundle(self.root / 'candidate', '1.3.0-rc.1')
        self.publish(False, '1.3.0-rc.1', candidate)
        with self.assertRaises(ValueError):
            self.publish(True, '1.3.0-rc.1', candidate)
        self.assertFalse(any('/latest/' in key or key.endswith('/downloads.json') and '/v' not in key for key in self.store.objects))

    def test_corrupt_artifact_and_wrong_signature_never_upload(self):
        artifact = next(self.release.glob('*-setup.exe'))
        artifact.write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'checksum'):
            self.publish(True)
        bundle(self.release)
        def reject(*args):
            raise ValueError('wrong trust key')
        self.verify = reject
        with self.assertRaisesRegex(ValueError, 'trust key'):
            self.publish(True)
        self.assertEqual(self.store.writes, [])

    def test_latest_installers_and_website_manifest_are_verified_and_not_cached(self):
        self.publish(True)
        prefix = publisher.STORAGE['prefix']
        downloads = json.loads(self.store.objects[prefix + 'downloads.json'])
        for platform, target in publisher.DOWNLOAD_TARGETS.items():
            entry = downloads['downloads'][platform]
            key = prefix + 'latest/' + target['alias']
            self.assertEqual(hashlib.sha256(self.store.objects[key]).hexdigest(), entry['sha256'])
            metadata = next(metadata for written, metadata in self.store.writes if written == key)
            self.assertIn('no-cache', metadata['CacheControl'])
            self.assertIn('attachment', metadata['ContentDisposition'])
        before = self.store.objects[prefix + 'downloads.json']
        older = bundle(self.root / 'older', '1.2.2')
        self.publish(True, '1.2.2', older)
        self.assertEqual(self.store.objects[prefix + 'downloads.json'], before)

    def test_alias_copy_failure_leaves_discovery_unchanged_and_retry_repairs_it(self):
        self.publish(True)
        prefix = publisher.STORAGE['prefix']
        old_feed = self.store.objects[prefix + 'latest.json']
        old_downloads = self.store.objects[prefix + 'downloads.json']
        newer = bundle(self.root / 'newer', '1.2.4')
        self.store.fail = 'latest/Sourccey-macos'
        with self.assertRaises(OSError):
            self.publish(True, '1.2.4', newer)
        self.assertEqual(self.store.objects[prefix + 'latest.json'], old_feed)
        self.assertEqual(self.store.objects[prefix + 'downloads.json'], old_downloads)
        self.store.fail = None
        self.assertTrue(self.publish(True, '1.2.4', newer)['is_latest'])

    def test_tampered_website_download_is_rejected_before_upload(self):
        path = self.release / 'downloads.json'
        downloads = json.loads(path.read_bytes())
        downloads['downloads']['windows-x86_64']['latestUrl'] = 'https://example.com/installer.exe'
        path.write_text(json.dumps(downloads))
        with self.assertRaisesRegex(ValueError, 'Website download'):
            self.publish(True)
        self.assertEqual(self.store.writes, [])

    def test_missing_platform_and_foreign_url_rejected(self):
        path = self.release / 'latest.json'
        manifest = json.loads(path.read_bytes())
        manifest['platforms'].pop('windows-x86_64')
        path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, 'all desktop platforms'):
            self.publish()
        bundle(self.release)
        manifest = json.loads(path.read_bytes())
        manifest['platforms']['windows-x86_64']['url'] = 'https://example.com/foreign.exe'
        path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, 'immutable desktop artifact'):
            self.publish()
        self.assertEqual(self.store.writes, [])


if __name__ == '__main__':
    unittest.main()
