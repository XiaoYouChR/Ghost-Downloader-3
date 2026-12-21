UI_CLASS = "com.xychr.ghostdownloader.features.huggingface_pack.HuggingFaceUi"


def mirrorOptions() -> dict:
    from .config import MIRROR_SITES, TOKEN_URL
    return {"sites": list(MIRROR_SITES), "tokenUrl": TOKEN_URL}


async def probeSites() -> dict[str, int]:
    from .config import probeMirrorLatencies
    return await probeMirrorLatencies()
