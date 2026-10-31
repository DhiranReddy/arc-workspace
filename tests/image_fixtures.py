"""Real small raster files for upload acceptance tests."""

from io import BytesIO

from PIL import Image


def raster(kind="PNG", size=(4, 4), color="red", frames=1):
    output = BytesIO()
    with Image.new("RGB", size, color) as image:
        if frames == 1:
            image.save(output, format=kind)
        else:
            others = [Image.new("RGB", size, "blue") for _ in range(frames - 1)]
            try:
                image.save(
                    output, format=kind, save_all=True, append_images=others, duration=100, loop=0
                )
            finally:
                for frame in others:
                    frame.close()
    return output.getvalue()
