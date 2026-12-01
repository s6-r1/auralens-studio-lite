#!/usr/bin/env python3
"""
AuraLens Studio Lite - Image-Only Web Server & HEIC Interoperability Backend
Serves the static web app and provides photo-only HEIC conversion, Apple MakerNote
injection, ISO-BMFF Photographic Style grafting, and .AAE sidecar generation.
Runs on macOS (sips) and Linux/Docker (libheif-examples + ffmpeg).
"""

import argparse
import http.server
import io
import json
import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.parse
import webbrowser
import zipfile
import zlib
from pathlib import Path

import style_porter

PORT = 8000
DIRECTORY = os.path.dirname(os.path.abspath(__file__))
BIND_HOST = '127.0.0.1'

# Official Apple Photographic Styles (Gen 2: iPhone 16 / iPhone 18 / iOS 27)
# key: (style_id 1..16, default_tone, default_color, default_intensity, apple_cast_codename, display_name, legacy_preset 1..6)
STYLE_REGISTRY = {
    'standard':      (1,   0.0,   0.0,  1.0,  'Standard',      'Standard',      1),
    'neutral':       (2,   0.40, -0.10, 0.80, 'Neutral',       'Neutral',       1),
    'rose-gold':     (3,  -0.20, -0.20, 0.75, 'BlushWarm',     'Rose Gold',     4),
    'amber':         (4,   0.20,  0.20, 1.0,  'TanWarm',       'Amber',         4),
    'cool-rose':     (5,   0.35, -0.10, 0.75, 'Cool',          'Cool Rose',     5),
    'natural':       (6,  -0.70, -0.15, 1.0,  'NoFilter',      'Natural',       1),
    'quiet':         (7,   0.50,  0.45, 1.0,  'WarmAuthentic', 'Quiet',         4),
    'vibrant':       (8,  -0.30,  0.33, 1.0,  'Colorful',      'Vibrant',       2),
    'cozy':          (9,  -0.75, -0.20, 1.0,  'Earthy',        'Cozy',          4),
    'ethereal':      (10,  0.68, -0.15, 1.0,  'CloudCover',    'Ethereal',      1),
    'dramatic':      (11, -0.76,  0.19, 1.0,  'UrbanCool',     'Dramatic',      3),
    'luminous':      (12,  0.35,  0.30, 1.0,  'DreamyHues',    'Luminous',      4),
    'stark-bw':      (13, -1.0,   0.0,  0.50, 'StarkBW',       'Stark B&W',     3),
    'gold':          (14,  0.20,  0.10, 0.85, 'GoldWarm',      'Gold',          4),
    'muted-bw':      (15,  0.40,  0.0,  0.50, 'LongGray',      'Muted B&W',     1),
    'bright':        (16,  0.18,  0.0,  1.0,  'BrightPop',     'Bright',        6),
    'rich-contrast': (11, -0.76,  0.19, 1.0,  'UrbanCool',     'Rich Contrast', 3),
    'muted':         (15,  0.40,  0.0,  0.50, 'LongGray',      'Muted',         1),
    'warm':          (4,   0.20,  0.20, 1.0,  'TanWarm',       'Warm',          4),
    'cool':          (5,   0.35, -0.10, 0.75, 'Cool',          'Cool',          5),
    'dramatic-bw':   (13, -1.0,   0.0,  0.50, 'StarkBW',       'Dramatic B&W',  3),
}


def resolve_style_info(style_input, custom_tone=None, custom_color=None, custom_intensity=None):
    """
    Resolve style parameters to Apple internal values:
    (style_id, tone, color, intensity, cast_name, display_name, legacy_preset)
    """
    key = str(style_input).lower().strip().replace(' ', '-').replace('_', '-')
    entry = STYLE_REGISTRY.get(key)
    if not entry:
        for _k, v in STYLE_REGISTRY.items():
            if str(v[0]) == str(style_input) or v[5].lower() == str(style_input).lower():
                entry = v
                break
    if not entry:
        entry = STYLE_REGISTRY['amber']

    style_id, def_tone, def_color, def_intensity, cast_name, display_name, legacy_preset = entry

    tone = def_tone if custom_tone is None else float(custom_tone)
    color = def_color if custom_color is None else float(custom_color)
    intensity = def_intensity if custom_intensity is None else float(custom_intensity)

    if abs(tone) > 1.0:
        tone = tone / 100.0
    if abs(color) > 1.0:
        color = color / 100.0
    if intensity > 1.0:
        intensity = intensity / 100.0

    return (style_id, tone, color, intensity, cast_name, display_name, legacy_preset)


def build_apple_makernote(style='amber', tone=None, color=None, intensity=None,
                          portrait=True, portrait_mode=1, version=27, style_version=3):
    """Build an Apple MakerNote blob with big-endian TIFF encoding and style bplists."""
    style_id, tone, color, intensity, _cast_name, _display_name, legacy_preset = resolve_style_info(
        style, tone, color, intensity
    )

    header = b'Apple iOS\x00\x00\x01MM'
    bplist_54 = plistlib.dumps({
        '0': 1,
        '1': float(tone),
        '2': float(color),
        '3': float(intensity),
        '4': int(style_id),
        '5': 1,
        '6': 4,
        '7': 0,
    }, fmt=plistlib.FMT_BINARY)
    bplist_40 = plistlib.dumps({
        '1': float(tone),
        '2': float(color),
        '3': int(legacy_preset),
    }, fmt=plistlib.FMT_BINARY)
    bplist_41 = plistlib.dumps({'1': 3}, fmt=plistlib.FMT_BINARY)
    bplist_42 = plistlib.dumps({'1': int(style_id)}, fmt=plistlib.FMT_BINARY)

    raw_tags = [
        (0x0001, 3, 1, int(version)),
        (0x0017, 4, 1, 3),
        (0x0019, 4, 1, 1 if portrait else 0),
        (0x0025, 3, 1, int(portrait_mode)),
        (0x0027, 3, 1, int(style_version)),
        (0x002A, 4, 1, int(style_version)),
        (0x002B, 9, 1, int(round(tone * 100)) & 0xFFFFFFFF),
        (0x002C, 9, 1, int(round(color * 100)) & 0xFFFFFFFF),
        (0x002D, 4, 1, int(round(intensity * 100))),
        (0x0040, 7, len(bplist_40), bplist_40),
        (0x0041, 7, len(bplist_41), bplist_41),
        (0x0042, 7, len(bplist_42), bplist_42),
        (0x0054, 7, len(bplist_54), bplist_54),
    ]
    raw_tags.sort(key=lambda t: t[0])

    n = len(raw_tags)
    data_start_offset = len(header) + 2 + n * 12 + 4
    ifd_entries = struct.pack('>H', n)
    data_block = bytearray()

    for tag, typ, count, val in raw_tags:
        if isinstance(val, (bytes, bytearray)):
            val_offset = data_start_offset + len(data_block)
            data_block.extend(val)
            ifd_entries += struct.pack('>HHII', tag, typ, count, val_offset)
        elif typ == 3:
            val_bytes = struct.pack('>H', val) + b'\x00\x00'
            ifd_entries += struct.pack('>HHI', tag, typ, count) + val_bytes
        else:
            ifd_entries += struct.pack('>HHII', tag, typ, count, val)

    ifd_entries += struct.pack('>I', 0)
    return header + ifd_entries + bytes(data_block)


def generate_apple_aae(model="iPhone 18 Pro", software="27.1", style="amber",
                       tone=None, color=None, intensity=None,
                       unlock_portrait=True, portrait_mode=1, aperture=2.8,
                       width=4032, height=3024):
    """Generate an Apple .AAE sidecar XML plist with raw-deflate adjustmentData."""
    style_id, tone, color, intensity, cast_name, _display_name, _legacy = resolve_style_info(
        style, tone, color, intensity
    )

    payload = {
        "formatVersion": 1,
        "metadata": {
            "masterWidth": int(width),
            "masterHeight": int(height),
            "orientation": 1
        },
        "versionInfo": {
            "buildNumber": "27A100",
            "appVersion": "1.0",
            "schemaRevision": 0,
            "platform": "iOS"
        },
        "adjustments": [
            {
                "identifier": "SemanticStyle",
                "formatVersion": 1,
                "enabled": True,
                "settings": {
                    "cast": cast_name,
                    "castId": int(style_id),
                    "tone": float(tone),
                    "color": float(color),
                    "intensity": float(intensity),
                    "deviceModel": model,
                    "hardwareIdentifier": "iPhone19,1",
                    "osVersion": software
                }
            }
        ]
    }

    if unlock_portrait:
        lighting_names = ['Natural', 'Studio', 'Contour', 'Stage', 'Stage Mono', 'High-Key Mono']
        lighting = lighting_names[portrait_mode] if 0 <= portrait_mode < len(lighting_names) else 'Studio'
        payload["adjustments"].append({
            "identifier": "PortraitEffect",
            "formatVersion": 1,
            "enabled": True,
            "settings": {
                "lighting": lighting,
                "aperture": float(aperture),
                "depthMapAttached": True
            }
        })

    json_bytes = json.dumps(payload, separators=(',', ':')).encode('utf-8')
    comp = zlib.compressobj(level=9, wbits=-zlib.MAX_WBITS)
    raw_deflate = comp.compress(json_bytes) + comp.flush()

    plist_dict = {
        "adjustmentBaseVersion": 0,
        "adjustmentData": raw_deflate,
        "adjustmentEditorBundleID": "com.apple.camera",
        "adjustmentFormatIdentifier": "com.apple.photo",
        "adjustmentFormatVersion": "1.4"
    }
    return plistlib.dumps(plist_dict, fmt=plistlib.FMT_XML)


def inject_exif_into_heic(heic_bytes, make='Apple', model='iPhone 18 Pro',
                           software='27.1', makernote=None):
    """Inject an Apple EXIF + MakerNote block into an existing HEIC file."""
    if makernote is None:
        makernote = build_apple_makernote()

    make_b = make.encode('ascii') + b'\x00'
    model_b = model.encode('ascii') + b'\x00'
    software_b = software.encode('ascii') + b'\x00'

    n_ifd0 = 4
    n_exif = 1
    i0s = 8
    i0z = 2 + n_ifd0 * 12 + 4
    e0s = i0s + i0z
    ds = e0s + 2 + n_exif * 12 + 4
    om = ds
    omd = om + len(make_b)
    osw = omd + len(model_b)
    omn = osw + len(software_b)

    def be(tag, typ, cnt, val):
        return struct.pack('>HHII', tag, typ, cnt, val)

    new_tiff = (
        b'MM' + struct.pack('>H', 42) + struct.pack('>I', i0s)
        + struct.pack('>H', n_ifd0)
        + be(0x010F, 2, len(make_b), om)
        + be(0x0110, 2, len(model_b), omd)
        + be(0x0131, 2, len(software_b), osw)
        + be(0x8769, 4, 1, e0s)
        + struct.pack('>I', 0)
        + struct.pack('>H', n_exif)
        + be(0x927C, 7, len(makernote), omn)
        + struct.pack('>I', 0)
        + make_b + model_b + software_b + makernote
    )

    mm_idx = heic_bytes.find(b'MM\x00\x2a')
    ii_idx = heic_bytes.find(b'II\x2a\x00')
    if mm_idx < 0 and ii_idx < 0:
        return heic_bytes
    tiff_idx = mm_idx if (mm_idx >= 0 and (ii_idx < 0 or mm_idx < ii_idx)) else ii_idx

    end = '>'
    old_tiff = heic_bytes[tiff_idx:]
    type_sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8}
    n_e = struct.unpack_from(end + 'H', old_tiff, 8)[0]
    last = 8 + 2 + n_e * 12 + 4
    exif_ptr = None
    for i in range(n_e):
        b = 8 + 2 + i * 12
        tag = struct.unpack_from(end + 'H', old_tiff, b)[0]
        typ = struct.unpack_from(end + 'H', old_tiff, b + 2)[0]
        cnt = struct.unpack_from(end + 'I', old_tiff, b + 4)[0]
        sz = type_sizes.get(typ, 1) * cnt
        if sz > 4:
            off = struct.unpack_from(end + 'I', old_tiff, b + 8)[0]
            last = max(last, off + sz)
        if tag == 0x8769:
            exif_ptr = struct.unpack_from(end + 'I', old_tiff, b + 8)[0]
    if exif_ptr:
        n_ee = struct.unpack_from(end + 'H', old_tiff, exif_ptr)[0]
        last = max(last, exif_ptr + 2 + n_ee * 12 + 4)
        for i in range(n_ee):
            b2 = exif_ptr + 2 + i * 12
            typ2 = struct.unpack_from(end + 'H', old_tiff, b2 + 2)[0]
            cnt2 = struct.unpack_from(end + 'I', old_tiff, b2 + 4)[0]
            sz2 = type_sizes.get(typ2, 1) * cnt2
            if sz2 > 4:
                off2 = struct.unpack_from(end + 'I', old_tiff, b2 + 8)[0]
                last = max(last, off2 + sz2)

    old_tiff_len = last
    delta = len(new_tiff) - old_tiff_len
    result = bytearray(heic_bytes[:tiff_idx] + new_tiff + heic_bytes[tiff_idx + old_tiff_len:])
    if delta == 0:
        return bytes(result)

    iloc_name_idx = bytes(result).find(b'iloc')
    if iloc_name_idx >= 0:
        body = bytes(result)[iloc_name_idx + 4:]
        version = body[0]
        ol = (body[4] >> 4) & 0xF
        ll = body[4] & 0xF
        bl = (body[5] >> 4) & 0xF
        il = (body[5] & 0xF) if version == 1 else 0
        item_count = struct.unpack_from('>H', body, 6)[0]

        off = 8
        for _ in range(item_count):
            off += 4
            if version == 1:
                off += 2
            if bl > 0:
                off += bl
            ext_count = struct.unpack_from('>H', body, off)[0]
            off += 2

            for _ in range(ext_count):
                if version == 1 and il > 0:
                    off += il
                ext_off_body = off
                ext_off_val = int.from_bytes(body[off:off + ol], 'big') if ol else 0
                off += ol
                ext_len_body = off
                ext_len_val = int.from_bytes(body[off:off + ll], 'big') if ll else 0
                off += ll

                abs_off_field = iloc_name_idx + 4 + ext_off_body
                abs_len_field = iloc_name_idx + 4 + ext_len_body

                if ext_off_val <= tiff_idx < ext_off_val + ext_len_val and ll > 0:
                    new_len = ext_len_val + delta
                    result[abs_len_field:abs_len_field + ll] = new_len.to_bytes(ll, 'big')
                elif ext_off_val > tiff_idx and ol > 0:
                    new_off = ext_off_val + delta
                    result[abs_off_field:abs_off_field + ol] = new_off.to_bytes(ol, 'big')

    mdat_name_idx = bytes(result).find(b'mdat')
    if mdat_name_idx >= 4:
        mdat_pos = mdat_name_idx - 4
        mdat_sz_field = struct.unpack_from('>I', result, mdat_pos)[0]
        if mdat_sz_field == 1:
            ext_sz = struct.unpack_from('>Q', result, mdat_pos + 8)[0]
            result[mdat_pos + 8:mdat_pos + 16] = struct.pack('>Q', ext_sz + delta)
        elif mdat_sz_field != 0:
            result[mdat_pos:mdat_pos + 4] = struct.pack('>I', len(result) - mdat_pos)

    return bytes(result)


def _find_image_tools():
    """Return available image conversion binaries across macOS and Linux."""
    return {
        'sips': shutil.which('sips') or ('/usr/bin/sips' if os.path.exists('/usr/bin/sips') else None),
        'heif_enc': shutil.which('heif-enc'),
        'heif_convert': shutil.which('heif-convert'),
        'ffmpeg': shutil.which('ffmpeg'),
    }


def _convert_jpeg_to_heic_file(jpg_path: str, heic_path: str) -> None:
    """Convert a JPEG file to HEIC using sips (macOS), heif-enc (libheif), or ffmpeg."""
    tools = _find_image_tools()
    if tools['sips']:
        res = subprocess.run(
            [tools['sips'], '-s', 'format', 'heic', '-s', 'formatOptions', '95', jpg_path, '--out', heic_path],
            capture_output=True, text=True
        )
    elif tools['heif_enc']:
        res = subprocess.run(
            [tools['heif_enc'], '-q', '95', jpg_path, '-o', heic_path],
            capture_output=True, text=True
        )
    elif tools['ffmpeg']:
        res = subprocess.run(
            [tools['ffmpeg'], '-y', '-i', jpg_path, '-c:v', 'libx265', '-pix_fmt', 'yuv420p', '-crf', '18', heic_path],
            capture_output=True, text=True
        )
    else:
        raise RuntimeError("HEIC export requires 'sips' (macOS), 'heif-enc' (libheif-examples), or 'ffmpeg' with libx265")

    if res.returncode != 0 or not os.path.exists(heic_path):
        raise RuntimeError(f"HEIC export conversion failed: {res.stderr}")


def _build_linear_thumbnail_heic(target_data: bytes, lt_w: int, lt_h: int) -> bytes:
    """Render a resized single-image HEIC thumbnail for ISO-BMFF linearthumbnail grafting."""
    tools = _find_image_tools()
    temp_paths = []
    try:
        with tempfile.NamedTemporaryFile(suffix='.heic', delete=False) as f:
            f.write(target_data)
            src_heic = f.name
        temp_paths.append(src_heic)
        heic_thumb = src_heic + '_th.heic'
        temp_paths.append(heic_thumb)

        if tools['sips']:
            jpg_thumb = src_heic + '_th.jpg'
            temp_paths.append(jpg_thumb)
            subprocess.run(
                [tools['sips'], '-z', str(lt_h), str(lt_w), src_heic, '--out', jpg_thumb],
                capture_output=True, check=True
            )
            subprocess.run(
                [tools['sips'], '-s', 'format', 'heic', jpg_thumb, '--out', heic_thumb],
                capture_output=True, check=True
            )
        elif tools['heif_convert'] and tools['ffmpeg'] and tools['heif_enc']:
            decoded_png = src_heic + '_dec.png'
            resized_png = src_heic + '_th.png'
            temp_paths.extend([decoded_png, resized_png])
            subprocess.run([tools['heif_convert'], src_heic, decoded_png], capture_output=True, check=True)
            subprocess.run(
                [tools['ffmpeg'], '-y', '-loglevel', 'error', '-i', decoded_png, '-vf', f'scale={lt_w}:{lt_h}', resized_png],
                capture_output=True, check=True
            )
            subprocess.run([tools['heif_enc'], '-q', '90', resized_png, '-o', heic_thumb], capture_output=True, check=True)
        else:
            raise RuntimeError("Thumbnail generation requires 'sips' (macOS) or 'heif-convert' + 'ffmpeg' + 'heif-enc'")

        return Path(heic_thumb).read_bytes()
    finally:
        for p in temp_paths:
            if os.path.exists(p):
                try:
                    os.remove(p)
                except OSError:
                    pass


def graft_styles_to_heic(target_data: bytes, style_id=1, tone=0.0, color=0.0, intensity=1.0):
    """Graft Apple Photographic Styles (Gen 2) auxiliary items and MakerNote tag 0x0054 into HEIC."""
    td = style_porter.discover_heic(target_data)
    primary = int(td['primary'])
    pw, ph = style_porter.dimensions_for_item(td['props'], primary)

    def generic_delta_size(w, h):
        bw, bh = (2880, 2160) if w >= h else (2160, 2880)
        scale = min(bw / w, bh / h, 1.0)
        even = lambda n: max(2, int(round(n * scale / 2.0)) * 2)
        return even(w), even(h)

    td['delta_size'] = td.get('delta_size') or style_porter.style_delta_size(pw, ph) or generic_delta_size(pw, ph)

    lt_w, lt_h = style_porter.STYLE_LINEAR_THUMB if pw >= ph else style_porter.STYLE_LINEAR_THUMB[::-1]
    t_data = _build_linear_thumbnail_heic(target_data, lt_w, lt_h)
    t_meta = style_porter.top_box(t_data, 'meta')
    t_iloc = style_porter.parse_iloc(t_data, t_meta)
    t_props = style_porter.parse_ipco_ipma(t_data, t_meta)

    linear_thumb = {
        'sample': style_porter.extract_item(t_data, t_iloc, 1),
        'hvcC': style_porter.property_box_bytes(t_data, t_props, 1, 'hvcC'),
        'ispe': style_porter._ispe_box(lt_w, lt_h),
        'pixi': style_porter.STYLE_PIXI_10BIT
    }

    manifest, _ftyp, _meta, retained, mn54 = style_porter.load_profile(style_porter.builtin_profile_bytes('48-12'))
    styles_blob = retained[int(manifest['donor_styles_item'])]
    mn54_type = int(manifest.get('smartstyle_makernote_type', 7))

    d = plistlib.loads(mn54)
    d['0'] = 1
    d['1'] = float(tone)
    d['2'] = float(color)
    d['3'] = float(intensity)
    d['4'] = int(style_id)
    d['5'] = 1
    d['6'] = 4
    d['7'] = 0
    mn54_payload = plistlib.dumps(d, fmt=plistlib.FMT_BINARY)

    out_bytes, report = style_porter.graft_style_graph(
        target_data, td, styles_blob, mn54_payload, mn54_type, linear_thumb, texture=True
    )
    return out_bytes, report


def _encode_stylized_heic_from_upload(uploaded_bytes: bytes, meta: dict):
    """Shared pipeline for /api/export-heic and /api/export-package."""
    style_param = meta.get('style_key') or meta.get('style_name') or meta.get('style_index') or 'amber'
    style_id, tone, color, intensity, _cast_name, display_name, _legacy = resolve_style_info(
        style_param, meta.get('tone'), meta.get('color'), meta.get('intensity')
    )
    print(f'[export-heic] Style: {display_name} (id={style_id}, tone={tone}, color={color}, intensity={intensity})')

    is_heic_input = (
        (len(uploaded_bytes) > 8 and uploaded_bytes[4:8] == b'ftyp')
        or (b'heic' in uploaded_bytes[:32] or b'mif1' in uploaded_bytes[:32])
    )

    if is_heic_input:
        heic_bytes, rep = graft_styles_to_heic(uploaded_bytes, style_id=style_id, tone=tone, color=color, intensity=intensity)
        return heic_bytes, rep

    jpg_path = None
    heic_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.jpg', delete=False) as temp_jpg:
            temp_jpg.write(uploaded_bytes)
            jpg_path = temp_jpg.name
        heic_path = jpg_path + '.heic'
        _convert_jpeg_to_heic_file(jpg_path, heic_path)
        with open(heic_path, 'rb') as f:
            base_heic = f.read()
    finally:
        for p in (jpg_path, heic_path):
            if p and os.path.exists(p):
                try:
                    os.remove(p)
                except OSError:
                    pass

    makernote = build_apple_makernote(
        style=style_param,
        tone=tone,
        color=color,
        intensity=intensity,
        portrait=meta.get('portrait', True),
        portrait_mode=int(meta.get('portrait_mode', 1)),
        version=int(meta['software'].split('.')[0]) if '.' in str(meta['software']) else 27,
        style_version=int(meta.get('style_version', 3)),
    )
    base_heic = inject_exif_into_heic(
        base_heic,
        make=meta['make'],
        model=meta['model'],
        software=meta['software'],
        makernote=makernote,
    )
    return graft_styles_to_heic(base_heic, style_id=style_id, tone=tone, color=color, intensity=intensity)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Photo-Meta')
        self.send_header('Access-Control-Expose-Headers', 'Content-Disposition')
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'strict-origin-when-cross-origin')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/api/health':
            body = json.dumps({'status': 'ok', 'edition': 'lite'}).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path.startswith('/api/'):
            self.send_error(404, "Endpoint not found")
            return

        super().do_GET()

    def do_POST(self):
        tools = _find_image_tools()

        if self.path == '/api/convert-heic':
            heic_path = None
            jpg_path = None
            try:
                content_length = int(self.headers.get('Content-Length', 0))
                if content_length <= 0:
                    self.send_error(400, "Empty payload")
                    return

                heic_bytes = self.rfile.read(content_length)
                with tempfile.NamedTemporaryFile(suffix='.heic', delete=False) as temp_heic:
                    temp_heic.write(heic_bytes)
                    heic_path = temp_heic.name
                jpg_path = heic_path + '.jpg'

                if tools['sips']:
                    res = subprocess.run(
                        [tools['sips'], '-s', 'format', 'jpeg', '-s', 'formatOptions', '95', heic_path, '--out', jpg_path],
                        capture_output=True, text=True
                    )
                elif tools['heif_convert']:
                    res = subprocess.run(
                        [tools['heif_convert'], '-q', '95', heic_path, jpg_path],
                        capture_output=True, text=True
                    )
                elif tools['ffmpeg']:
                    res = subprocess.run(
                        [tools['ffmpeg'], '-y', '-i', heic_path, '-q:v', '2', jpg_path],
                        capture_output=True, text=True
                    )
                else:
                    self.send_error(500, "No HEIC conversion utility found (sips, heif-convert, or ffmpeg required)")
                    return

                if res.returncode != 0 or not os.path.exists(jpg_path):
                    self.send_error(500, f"HEIC conversion failed: {res.stderr}")
                    return

                jpeg_bytes = Path(jpg_path).read_bytes()
                self.send_response(200)
                self.send_header('Content-Type', 'image/jpeg')
                self.send_header('Content-Length', str(len(jpeg_bytes)))
                self.end_headers()
                self.wfile.write(jpeg_bytes)
            except Exception as e:
                self.send_error(500, f"Server error: {str(e)}")
            finally:
                for p in (heic_path, jpg_path):
                    if p and os.path.exists(p):
                        try:
                            os.remove(p)
                        except OSError:
                            pass
            return

        if self.path == '/api/export-heic':
            try:
                content_length = int(self.headers.get('Content-Length', 0))
                if content_length <= 0:
                    self.send_error(400, "Empty payload")
                    return

                uploaded_bytes = self.rfile.read(content_length)
                meta_header = self.headers.get('X-Photo-Meta', '')
                try:
                    meta = json.loads(meta_header) if meta_header else {}
                except Exception:
                    meta = {}

                defaults = {
                    'make': 'Apple', 'model': 'iPhone 18 Pro', 'software': '27.2',
                    'style_index': 1, 'style_version': 3, 'tone': 0.0, 'color': 0.0, 'intensity': 1.0,
                }
                defaults.update(meta)
                heic_bytes, _rep = _encode_stylized_heic_from_upload(uploaded_bytes, defaults)
                base_name = defaults.get('base_name', 'Photo')

                self.send_response(200)
                self.send_header('Content-Type', 'image/heic')
                self.send_header('Content-Disposition', f'inline; filename="{base_name}.heic"')
                self.send_header('Content-Length', str(len(heic_bytes)))
                self.end_headers()
                self.wfile.write(heic_bytes)
            except Exception as e:
                import traceback
                print('[export-heic] ERROR:', traceback.format_exc())
                self.send_error(500, f"Server error: {str(e)}")
            return

        if self.path == '/api/create-aae':
            try:
                content_length = int(self.headers.get('Content-Length', 0))
                payload = json.loads(self.rfile.read(content_length)) if content_length > 0 else {}
                style_param = payload.get('style_key') or payload.get('style_name') or payload.get('style_id') or 'amber'
                aae_bytes = generate_apple_aae(
                    model=payload.get('model', 'iPhone 18 Pro'),
                    software=payload.get('software', '27.1'),
                    style=style_param,
                    tone=payload.get('tone'),
                    color=payload.get('color'),
                    intensity=payload.get('intensity'),
                    unlock_portrait=payload.get('unlock_portrait', True),
                    portrait_mode=int(payload.get('portrait_mode', 1)),
                    aperture=float(payload.get('aperture', 2.8)),
                    width=int(payload.get('width', 4032)),
                    height=int(payload.get('height', 3024)),
                )
                self.send_response(200)
                self.send_header('Content-Type', 'application/xml')
                self.send_header('Content-Length', str(len(aae_bytes)))
                self.end_headers()
                self.wfile.write(aae_bytes)
            except Exception as e:
                self.send_error(500, f"Server error: {str(e)}")
            return

        if self.path == '/api/export-package':
            try:
                content_length = int(self.headers.get('Content-Length', 0))
                if content_length <= 0:
                    self.send_error(400, "Empty payload")
                    return

                uploaded_bytes = self.rfile.read(content_length)
                meta_header = self.headers.get('X-Photo-Meta', '')
                try:
                    meta = json.loads(meta_header) if meta_header else {}
                except Exception:
                    meta = {}

                defaults = {
                    'make': 'Apple', 'model': 'iPhone 18 Pro', 'software': '27.2',
                    'style_name': 'Amber', 'style_key': 'amber', 'style_index': 4, 'style_version': 3,
                    'tone': 0.20, 'color': 0.20, 'intensity': 1.0, 'portrait': True, 'portrait_mode': 1,
                    'aperture': 2.8, 'base_name': 'Photo',
                }
                defaults.update(meta)
                base_name = defaults.get('base_name', 'Photo')
                style_param = defaults.get('style_key') or defaults.get('style_name') or defaults.get('style_index') or 'amber'

                heic_bytes, _rep = _encode_stylized_heic_from_upload(uploaded_bytes, defaults)
                aae_bytes = generate_apple_aae(
                    model=defaults['model'],
                    software=defaults['software'],
                    style=style_param,
                    tone=defaults.get('tone'),
                    color=defaults.get('color'),
                    intensity=defaults.get('intensity'),
                    unlock_portrait=defaults.get('portrait', True),
                    portrait_mode=int(defaults.get('portrait_mode', 1)),
                    aperture=float(defaults.get('aperture', 2.8)),
                    width=int(defaults.get('width', 4032)),
                    height=int(defaults.get('height', 3024)),
                )

                zip_buffer = io.BytesIO()
                with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
                    zf.writestr(f"{base_name}.heic", heic_bytes)
                    zf.writestr(f"{base_name}.AAE", aae_bytes)
                zip_data = zip_buffer.getvalue()

                self.send_response(200)
                self.send_header('Content-Type', 'application/zip')
                self.send_header('Content-Disposition', f'attachment; filename="{base_name}-Package.zip"')
                self.send_header('Content-Length', str(len(zip_data)))
                self.end_headers()
                self.wfile.write(zip_data)
            except Exception as e:
                self.send_error(500, f"Server error: {str(e)}")
            return

        self.send_error(404, "Endpoint not found")

    def guess_type(self, path):
        if path.endswith('.heic') or path.endswith('.heif'):
            return 'image/heic'
        if path.endswith('.js'):
            return 'application/javascript'
        if path.lower().endswith('.aae'):
            return 'application/xml'
        return super().guess_type(path)


class ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def _start_server(host, port, no_browser):
    with ReusableThreadingHTTPServer((host, port), Handler) as httpd:
        url = f"http://{host}:{port}"
        print("=" * 65)
        print("  AuraLens Studio Lite - Image-Only Server Running")
        print(f"  URL: {url}")
        print(f"  Serving from: {DIRECTORY}")
        print("  HEIC Engine: " + ("macOS sips" if os.path.exists('/usr/bin/sips') else "libheif / ffmpeg"))
        print("=" * 65)
        sys.stdout.flush()
        if not no_browser:
            webbrowser.open(url)
        httpd.serve_forever()


def run():
    global PORT, BIND_HOST
    env_port = os.environ.get('PORT')
    default_host = '0.0.0.0' if env_port else '127.0.0.1'
    default_no_browser = bool(env_port)

    parser = argparse.ArgumentParser(description='AuraLens Studio Lite Server')
    parser.add_argument('--host', default=default_host, help='Host to bind')
    parser.add_argument('--port', type=int, default=None, help='Exact port to bind')
    parser.add_argument('--no-browser', action='store_true', default=default_no_browser, help='Do not open system browser')
    args, _ = parser.parse_known_args()

    BIND_HOST = args.host
    if args.port is not None:
        PORT = args.port
        _start_server(BIND_HOST, PORT, args.no_browser)
        return

    PORT = int(env_port or PORT)
    for _ in range(10):
        try:
            _start_server(BIND_HOST, PORT, args.no_browser)
            return
        except OSError:
            PORT += 1
    raise RuntimeError(f"Could not find an available port near {PORT}")


if __name__ == '__main__':
    try:
        run()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        sys.exit(0)
