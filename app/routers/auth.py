from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException

from ..auth import create_access_token, hash_password, verify_password
from ..dependencies import current_user
from ..models import AuthResponse, LoginRequest, UserCreate, UserPublic
from ..store import store

router = APIRouter(prefix="/auth", tags=["auth"])


def public_user(user: dict[str, str]) -> UserPublic:
    return UserPublic(id=user["id"], name=user["name"], email=user["email"])


@router.post("/signup", response_model=AuthResponse, status_code=201)
def signup(payload: UserCreate) -> AuthResponse:
    email = payload.email.lower().strip()
    if store.find_user_by_email(email):
        raise HTTPException(status_code=409, detail="An account with this email already exists")
    user = {
        "id": str(uuid4()),
        "name": payload.name.strip(),
        "email": email,
        "password_hash": hash_password(payload.password),
    }
    store.add_user(user)
    return AuthResponse(access_token=create_access_token(UUID(user["id"])), user=public_user(user))


@router.post("/login", response_model=AuthResponse)
def login(payload: LoginRequest) -> AuthResponse:
    user = store.find_user_by_email(payload.email.lower().strip())
    if not user or not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    return AuthResponse(access_token=create_access_token(UUID(user["id"])), user=public_user(user))


@router.get("/me", response_model=UserPublic)
def me(user: dict[str, str] = Depends(current_user)) -> UserPublic:
    return public_user(user)
