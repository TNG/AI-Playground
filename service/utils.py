import hashlib
import logging
import os
import shutil
from typing import IO

# Import from the backend_shared package
import config


# Path handling utilities
def repo_local_root_dir_name(repo_id):
    """Convert a repo ID to a local directory name by replacing / with ---"""
    return "---".join(repo_id.split("/")[:2])


def extract_model_id_pathsegments(repo_id) -> str:
    """Extract the model ID path segments from a repo ID"""
    return "/".join(repo_id.split("/")[2:])


def flat_repo_local_dir_name(repo_id):
    """Convert a repo ID to a flat local directory name by replacing all / with ---"""
    return "---".join(repo_id.split("/"))


def trim_repo(repo_id):
    """Trim a repo ID to just the first two segments"""
    return "/".join(repo_id.split("/")[:2])


def hf_chunk_http_ok(status: int, resume_from: int) -> bool:
    """Whether an HTTP status is acceptable for a Hugging Face file chunk download."""
    if resume_from > 0:
        return status in (200, 206)
    return status == 200


def is_single_file(filename: str):
    """Check if a filename is a single file (not a directory)"""
    return (
        filename.endswith(".safetensors")
        or filename.endswith(".bin")
        or filename.endswith(".gguf")
    )


def is_specific_file_reference(repo_id: str) -> bool:
    """Check if repo_id references a specific file (has file extension)"""
    return repo_id.endswith((".gguf", ".safetensors", ".bin", ".pt", ".pth"))


def get_comfyui_faceswap_facerestore_path(type: str, repo_id: str) -> str:
    """
    Get the ComfyUI directory path for a faceswap or facerestore model.

    Args:
        type: Model type ('faceswap' or 'facerestore')
        repo_id: Repository ID of the model

    Returns:
        Absolute path to the model in ComfyUI's models directory
    """
    if type not in ("faceswap", "facerestore"):
        raise ValueError(f"Invalid type for ComfyUI path: {type}")

    comfy_ui_root = os.path.abspath(config.comfy_ui_root_path)
    flat_name = flat_repo_local_dir_name(repo_id)

    if type == "faceswap":
        return os.path.join(comfy_ui_root, "models", "insightface", flat_name)
    else:  # facerestore
        return os.path.join(comfy_ui_root, "models", "facerestore_models", flat_name)


# Model existence checking
def check_mmodel_exist(type: str, repo_id: str, backend: str, model_path: str) -> bool:
    """Check if a model exists in the directory the app configured for its type"""
    logging.info(f"checking model {repo_id} of type {type} in backend {backend}")
    if not model_path:
        raise ValueError(f"No model directory configured for {backend} type {type}")
    return check_model_exists_with_path(type, repo_id, model_path)


def check_model_exists_with_path(type: str, repo_id: str, model_path: str) -> bool:
    """Check if a model exists at the given path, and restore to ComfyUI if needed for faceswap/facerestore"""
    # Resolve absolute path
    model_path = os.path.abspath(model_path)

    if type == "faceswap" or type == "facerestore":
        storage_path = os.path.join(model_path, flat_repo_local_dir_name(repo_id))

        # Check if model exists in storage. The reactor node requires the flat name
        # to be the model file itself; a directory (left by an older broken download)
        # does not count and must trigger a re-download.
        if not os.path.isfile(storage_path):
            return False

        # For faceswap/facerestore, also check and restore to ComfyUI directory
        comfy_ui_path = get_comfyui_faceswap_facerestore_path(type, repo_id)

        # If not in ComfyUI directory, restore from storage
        if not os.path.isfile(comfy_ui_path):
            logging.info(
                f"Restoring {type} model {repo_id} from storage to ComfyUI directory"
            )
            copy_faceswap_facerestore_to_comfyui(type, repo_id, model_path)

        return True
    elif type == "nsfwdetector":
        dir_to_look_for = os.path.join(
            model_path, "vit-base-nsfw-detector", extract_model_id_pathsegments(repo_id)
        )
        # Check if the specific file exists
        return os.path.isfile(dir_to_look_for)
    elif type == "ggufLLM" or (isinstance(repo_id, str) and repo_id.endswith(".gguf")):
        # For GGUF files, distinguish between specific file references and repo-only references
        dir_to_look_for = os.path.join(
            model_path,
            repo_local_root_dir_name(repo_id),
            extract_model_id_pathsegments(repo_id),
        )

        # Check if repo_id specifies a specific file
        if is_specific_file_reference(repo_id):
            # For specific file references, check for exact file match
            return os.path.isfile(dir_to_look_for)
        else:
            # For repo-only references, check if any .gguf file exists in the directory
            if os.path.isdir(dir_to_look_for):
                for file in os.listdir(dir_to_look_for):
                    if file.endswith(".gguf"):
                        return True
            return False
    else:
        # For other model types, apply the same logic
        dir_to_look_for = os.path.join(
            model_path,
            repo_local_root_dir_name(repo_id),
            extract_model_id_pathsegments(repo_id),
        )

        # Check if repo_id specifies a specific file
        if is_specific_file_reference(repo_id):
            # For specific file references, check for exact file match
            return os.path.isfile(dir_to_look_for)
        else:
            # For repo-only references, check if directory exists
            return os.path.exists(dir_to_look_for)


# File operations
def calculate_sha256(file_path: str):
    """Calculate the SHA256 hash of a file"""
    with open(file_path, "rb") as f:
        file_hash = hashlib.sha256()
        while chunk := f.read(8192):
            file_hash.update(chunk)
    return file_hash.hexdigest()


def create_cache_path(sha256: str, file_size: int):
    """Create a cache path for a file based on its SHA256 hash and size"""
    cache_dir = "./cache"
    sub_dirs = [sha256[i : i + 4] for i in range(0, len(sha256), 4)]
    cache_path = os.path.abspath(
        os.path.join(cache_dir, *sub_dirs, f"{sha256}_{file_size}")
    )
    return cache_path


def cache_file(file_path: IO[bytes] | str, file_size: int):
    """Cache a file using its SHA256 hash and size"""
    sha256 = calculate_sha256(file_path)

    cache_path = create_cache_path(sha256, file_size)

    if not os.path.exists(cache_path):
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        os.rename(file_path, cache_path)

    if os.path.exists(file_path):
        os.remove(file_path)
    os.link(cache_path, file_path)


def remove_existing_filesystem_resource(path: str):
    """Remove an existing file or directory"""
    if os.path.exists(path):
        if os.path.isdir(path):
            shutil.rmtree(path)
        else:
            os.remove(path)


def copy_faceswap_facerestore_to_comfyui(
    type: str, repo_id: str, storage_model_path: str
) -> bool:
    """
    Copy faceswap or facerestore models from our storage location to ComfyUI's models directory.

    Args:
        type: Model type ('faceswap' or 'facerestore')
        repo_id: Repository ID of the model
        storage_model_path: The storage location the model was downloaded to

    Returns:
        True if copy was successful, False otherwise
    """
    if type not in ("faceswap", "facerestore"):
        logging.warning(
            f"copy_faceswap_facerestore_to_comfyui called for unsupported type: {type}"
        )
        return False

    try:
        # Get storage path (where models are downloaded)
        storage_path = os.path.abspath(storage_model_path)

        # Construct source and destination paths
        flat_name = flat_repo_local_dir_name(repo_id)
        source_path = os.path.join(storage_path, flat_name)
        dest_path = get_comfyui_faceswap_facerestore_path(type, repo_id)
        dest_dir = os.path.dirname(dest_path)

        # Check if source exists
        if not os.path.exists(source_path):
            logging.warning(
                f"Source model not found at {source_path}, cannot copy to ComfyUI"
            )
            return False

        # Create destination directory if it doesn't exist
        os.makedirs(dest_dir, exist_ok=True)

        # Remove existing destination if it exists
        if os.path.exists(dest_path):
            if os.path.isdir(dest_path):
                shutil.rmtree(dest_path)
            else:
                os.remove(dest_path)

        # Copy model (file or directory)
        if os.path.isdir(source_path):
            shutil.copytree(source_path, dest_path)
            logging.info(f"Copied directory {source_path} to {dest_path}")
        else:
            shutil.copy2(source_path, dest_path)
            logging.info(f"Copied file {source_path} to {dest_path}")

        return True
    except Exception as e:
        logging.error(f"Failed to copy {type} model {repo_id} to ComfyUI: {e}")
        return False
