#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["boto3==1.44.20"]
# ///
"""Verify and stage desktop releases; promote stable discovery only after mirroring.

Run writes only in the workflow's serialized publisher. Never use the kiosk prefix.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import quote, unquote

ROOT = Path(__file__).resolve().parents[2]
STORAGE = json.loads((ROOT / 'scripts/release/storage.json').read_text())
DOWNLOAD_TARGETS = json.loads((ROOT / 'scripts/release/download-targets.json').read_text())
PLATFORMS = {'windows-x86_64', 'darwin-x86_64', 'darwin-aarch64',
             'linux-x86_64', 'linux-x86_64-deb', 'linux-x86_64-appimage'}


def version(value):
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', value):
        raise ValueError('Stable promotion requires a stable SemVer version')
    return tuple(map(int, value.split('.')))


def verify_signature(artifact, signature):
    key = json.loads((ROOT / 'src-tauri/tauri.conf.json').read_text())['plugins']['updater']['pubkey']
    import base64
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        (folder / 'key.pub').write_bytes(base64.b64decode(key, validate=True))
        (folder / 'signature').write_bytes(base64.b64decode(signature, validate=True))
        subprocess.run(['minisign', '-Vm', str(artifact), '-p', str(folder / 'key.pub'),
                        '-x', str(folder / 'signature')], check=True, capture_output=True)


def verify_bundle(bundle, tag, verify=verify_signature):
    if STORAGE['prefix'] != 'updater/sourccey-desktop/' or STORAGE['base_url'] != 'https://sourccey.nyc3.digitaloceanspaces.com/updater/sourccey-desktop/':
        raise ValueError('Desktop storage must remain isolated from kiosk storage')
    manifest = json.loads((bundle / 'latest.json').read_bytes())
    if tag != 'v' + manifest['version'] or not re.fullmatch(r'v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?', tag):
        raise ValueError('Tag and manifest version differ')
    if set(manifest['platforms']) != PLATFORMS:
        raise ValueError('Release must include all desktop platforms and Linux formats')
    hashes = {}
    for line in (bundle / 'SHA256SUMS').read_text().splitlines():
        digest, name = line.split('  ', 1)
        if not re.fullmatch(r'[a-f0-9]{64}', digest) or not re.fullmatch(r'[A-Za-z0-9_.-]+', name) or name in hashes:
            raise ValueError('Unsafe or duplicate checksum entry')
        hashes[name] = digest
        with (bundle / name).open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != digest:
                raise ValueError('Artifact checksum mismatch: ' + name)
    expected_files = set(hashes) | {'latest.json', 'downloads.json', 'SHA256SUMS'}
    if {p.name for p in bundle.iterdir()} != expected_files:
        raise ValueError('Unexpected or missing release files')
    base = STORAGE['base_url'] + tag + '/'
    for target in manifest['platforms'].values():
        names = [name for name in hashes if target['url'] == base + quote(name)]
        if len(names) != 1 or names[0] + '.sig' not in hashes:
            raise ValueError('Updater URL must reference an included immutable desktop artifact')
        artifact = bundle / names[0]
        signature = (bundle / (names[0] + '.sig')).read_text().strip()
        if signature != target['signature']:
            raise ValueError('Updater signature mismatch')
        verify(artifact, signature)
    downloads = json.loads((bundle / 'downloads.json').read_bytes())
    if downloads['version'] != manifest['version'] or set(downloads['downloads']) != set(DOWNLOAD_TARGETS):
        raise ValueError('Website downloads must include every desktop installer')
    for platform, target in DOWNLOAD_TARGETS.items():
        entry = downloads['downloads'][platform]
        names = [name for name in hashes if entry['url'] == base + quote(name) and name.endswith(target['suffix'])]
        if len(names) != 1 or entry['sha256'] != hashes[names[0]] or entry['latestUrl'] != STORAGE['base_url'] + 'latest/' + target['alias']:
            raise ValueError('Website download must match a checksummed immutable installer')
    return manifest


def object_hash(client, key):
    try:
        response = client.get_object(Bucket=STORAGE['bucket'], Key=key)
    except client.exceptions.NoSuchKey:
        return None
    stream = response['Body']
    try:
        digest = hashlib.sha256()
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
        return digest.hexdigest()
    finally:
        stream.close()


def object_bytes(client, key):
    try:
        response = client.get_object(Bucket=STORAGE['bucket'], Key=key)
    except client.exceptions.NoSuchKey:
        return None
    stream = response['Body']
    try:
        data = stream.read(65537)
        if len(data) > 65536:
            raise ValueError('Discovery manifest is too large')
        return data
    finally:
        stream.close()


def put(client, key, body, immutable):
    client.put_object(Bucket=STORAGE['bucket'], Key=key, Body=body, ACL='public-read',
                      ContentType='application/json' if key.endswith('.json') else 'application/octet-stream',
                      CacheControl='public, max-age=31536000, immutable' if immutable else 'no-cache, max-age=0, must-revalidate')


def promote_downloads(client, bundle, tag):
    downloads = json.loads((bundle / 'downloads.json').read_bytes())
    checksums = []
    for platform, entry in downloads['downloads'].items():
        source = unquote(entry['url'].rsplit('/', 1)[1])
        alias = DOWNLOAD_TARGETS[platform]['alias']
        for extra in ['', '.sig'] if (bundle / (source + '.sig')).exists() else ['']:
            key = STORAGE['prefix'] + 'latest/' + alias + extra
            client.copy_object(Bucket=STORAGE['bucket'], Key=key,
                               CopySource={'Bucket': STORAGE['bucket'], 'Key': STORAGE['prefix'] + tag + '/' + source + extra},
                               ACL='public-read', MetadataDirective='REPLACE', ContentType='application/octet-stream',
                               ContentDisposition='attachment; filename="' + alias + extra + '"',
                               CacheControl='no-cache, max-age=0, must-revalidate')
            with (bundle / (source + extra)).open('rb') as stream:
                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
            if object_hash(client, key) != digest:
                raise ValueError('Latest installer verification failed')
            checksums.append(digest + '  ' + alias + extra)
    body = ('\n'.join(sorted(checksums)) + '\n').encode()
    put(client, STORAGE['prefix'] + 'latest/SHA256SUMS', body, False)
    if object_bytes(client, STORAGE['prefix'] + 'latest/SHA256SUMS') != body:
        raise ValueError('Latest checksum verification failed')
    body = (bundle / 'downloads.json').read_bytes()
    put(client, STORAGE['prefix'] + 'downloads.json', body, False)
    if object_bytes(client, STORAGE['prefix'] + 'downloads.json') != body:
        raise ValueError('Website discovery verification failed')


def publish(client, bundle, tag, latest=False, verify=verify_signature):
    manifest = verify_bundle(bundle, tag, verify)
    if latest:
        version(manifest['version'])
    prefix = STORAGE['prefix']
    names = sorted(p.name for p in bundle.iterdir())
    # Preflight the entire immutable folder before the first write. Retries must
    # reuse the already-built CI artifact, never rebuild the same release tag.
    expected, missing = {}, []
    for name in names:
        with (bundle / name).open('rb') as stream:
            expected[name] = hashlib.file_digest(stream, 'sha256').hexdigest()
        current = object_hash(client, prefix + tag + '/' + name)
        if current is None:
            missing.append(name)
        elif current != expected[name]:
            raise ValueError('Published tag has different bytes; choose a new tag')
    for name in sorted(missing, key=lambda name: name == 'latest.json'):
        with (bundle / name).open('rb') as stream:
            put(client, prefix + tag + '/' + name, stream, True)
    for name in names:
        if object_hash(client, prefix + tag + '/' + name) != expected[name]:
            raise ValueError('Uploaded release verification failed')
    status = 'staged'
    if latest:
        current_bytes = object_bytes(client, prefix + 'latest.json')
        current = json.loads(current_bytes) if current_bytes else None
        if current and version(current['version']) > version(manifest['version']):
            return {'tag': tag, 'latest_status': 'newer_exists', 'is_latest': False}
        if current and current['version'] == manifest['version'] and current != manifest:
            raise ValueError('Stable feed differs from immutable release')
        # Confirm current discovery points at the immutable bytes before moving it.
        if current_bytes and current_bytes != object_bytes(client, prefix + 'v' + current['version'] + '/latest.json'):
            raise ValueError('Current discovery differs from its immutable release')
        promote_downloads(client, bundle, tag)
        body = (bundle / 'latest.json').read_bytes()
        put(client, prefix + 'latest.json', body, False)
        if object_bytes(client, prefix + 'latest.json') != body:
            raise ValueError('Stable promotion verification failed')
        status = 'promoted'
    return {'tag': tag, 'latest_status': status, 'is_latest': latest,
            'release_url': STORAGE['base_url'] + tag + '/',
            'downloads_url': STORAGE['base_url'] + 'downloads.json' if latest else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--tag', required=True)
    parser.add_argument('--latest', action='store_true')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--result-json', type=Path)
    args = parser.parse_args()
    if args.dry_run:
        manifest = verify_bundle(args.bundle, args.tag)
        if args.latest:
            version(manifest['version'])
        aliases = [STORAGE['prefix'] + 'latest/' + target['alias'] for target in DOWNLOAD_TARGETS.values()]
        result = {'tag': args.tag, 'objects': [STORAGE['prefix'] + args.tag + '/' + p.name for p in args.bundle.iterdir()],
                  'latest_installers': aliases if args.latest else [], 'promote_stable': args.latest}
    else:
        import boto3
        client = boto3.client('s3', endpoint_url=f"https://{STORAGE['region']}.digitaloceanspaces.com",
                              region_name=STORAGE['region'], aws_access_key_id=os.environ['SPACES_ACCESS_KEY_ID'],
                              aws_secret_access_key=os.environ['SPACES_SECRET_ACCESS_KEY'])
        result = publish(client, args.bundle, args.tag, args.latest)
    if args.result_json:
        args.result_json.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
