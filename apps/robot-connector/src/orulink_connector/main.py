"""Connector scaffold: health and authenticated, explicitly unverified status.

No Runtime discovery, pairing, Application launch, or device calls are made here.
"""

from datetime import datetime, timezone
import secrets
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

from . import __version__
from .config import Settings


class HealthReport(BaseModel):
    status: Literal["ok"] = "ok"
    phase: Literal["scaffold"] = "scaffold"
    version: str = __version__
    hardware_ready: Literal[False] = False


class ConnectionStatus(BaseModel):
    contract_version: Literal[1] = 1
    observed_at: str
    connector: Literal["ready"] = "ready"
    runtime: Literal["not_checked"] = "not_checked"
    application: Literal["not_connected"] = "not_connected"
    robot: Literal["unknown"] = "unknown"
    integration_ready: Literal[False] = False


def create_app(settings: Settings | None = None) -> FastAPI:
    configured = settings if settings is not None else Settings.from_environment()
    app = FastAPI(
        title="ORULINK Robot Connector",
        version=__version__,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    bearer = HTTPBearer(auto_error=False)

    def require_backend(
        credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    ) -> None:
        if not configured.token:
            raise HTTPException(503, detail="Connector authentication is not configured")
        supplied = credentials.credentials if credentials is not None else ""
        if not secrets.compare_digest(supplied.encode(), configured.token.encode()):
            raise HTTPException(
                401,
                detail="Invalid connector credentials",
                headers={"WWW-Authenticate": "Bearer"},
            )

    @app.get("/health", response_model=HealthReport)
    def health() -> HealthReport:
        return HealthReport()

    @app.get(
        "/internal/status",
        response_model=ConnectionStatus,
        dependencies=[Depends(require_backend)],
    )
    def status() -> ConnectionStatus:
        return ConnectionStatus(observed_at=datetime.now(timezone.utc).isoformat())

    return app
