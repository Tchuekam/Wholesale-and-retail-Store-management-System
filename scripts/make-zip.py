import os
import sys
import zipfile

def zip_dir(src_dir, dest_zip):
    src_dir = os.path.abspath(src_dir)
    with zipfile.ZipFile(dest_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(src_dir):
            for file in files:
                abs_path = os.path.join(root, file)
                rel_path = os.path.relpath(abs_path, src_dir).replace('\\', '/')
                zf.write(abs_path, rel_path)

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print("Usage: make-zip.py <source_dir> <output_zip>")
        sys.exit(1)
    zip_dir(sys.argv[1], sys.argv[2])
    print(f"Clean archive created: {sys.argv[2]}")
