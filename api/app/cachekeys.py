"""Redis keys shared by more than one module, so a writer and its reader can't drift apart."""


def torbox_cdn(item_id, file_id, ip: str) -> str:
    """A resolved TorBox download link for one viewer's IP (written by the pre-warm, read by /play)."""
    return f"play:cdn:v2:{item_id}:{file_id}:{ip}"
