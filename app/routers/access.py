"""Scoped delivery roles, people relationships, and organization administration."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from .. import ratelimit
from ..auth import verify_password
from ..dependencies import (
    current_user,
    is_lead,
    is_manager_of,
    is_org_admin,
    require_project_admin,
    require_project_member,
)
from ..models import AccessChange, Organization, OrganizationRoleChange, OwnershipTransfer
from ..store import store

router = APIRouter(tags=["access"])


def fresh_actor(user: dict[str, str]) -> dict[str, str]:
    actor = store.get_user(UUID(user["id"]))
    if not actor or actor.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return actor


@router.get("/projects/{project_id}/access")
def access(
    project_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
):
    project = require_project_member(project_id, user)
    actor = UUID(user["id"])
    direct_reports = [
        member for member in project.member_ids if is_manager_of(project, user, member)
    ]
    response.headers["X-Direct-Reports-Total-Count"] = str(len(direct_reports))
    direct_reports = (
        direct_reports if limit is None else direct_reports[offset : offset + limit]
    )
    return {
        "project_id": project.id,
        "policy": project.access_policy,
        "organization_id": project.organization_id,
        "organization_owner_id": store.get_organization(project.organization_id).owner_id
        if project.organization_id and is_org_admin(project, user)
        else None,
        "org_admin_ids": (
            store.get_organization(project.organization_id).admin_ids
            if project.organization_id and is_org_admin(project, user)
            else []
        ),
        "roles": ["member"]
        + (["lead"] if is_lead(project, user) else [])
        + (["manager"] if actor in project.manager_ids else [])
        + (["org_admin"] if is_org_admin(project, user) else []),
        "direct_reports": direct_reports,
    }


@router.put("/projects/{project_id}/members/{member_id}/access")
def change_access(
    project_id: UUID,
    member_id: UUID,
    payload: AccessChange,
    user: dict[str, str] = Depends(current_user),
):
    def apply():
        fresh = fresh_actor(user)
        project = require_project_admin(project_id, fresh)
        if project.access_policy != 2:
            raise HTTPException(
                status_code=409, detail="Enable scoped access before assigning these roles"
            )
        if member_id not in project.member_ids:
            raise HTTPException(status_code=404, detail="Member not found")
        if str(member_id) == fresh["id"] and (
            (payload.manager and member_id not in project.manager_ids)
            or (payload.lead and not is_lead(project, fresh))
        ):
            raise HTTPException(status_code=403, detail="Another admin must grant your new roles")
        if member_id == project.owner_id and not payload.lead:
            raise HTTPException(
                status_code=400,
                detail="Transfer project ownership before removing its delivery lead",
            )
        if not payload.manager and member_id in project.reporting_lines.values():
            raise HTTPException(
                status_code=409, detail="Reassign this manager's reports before removing the role"
            )
        managers = [person for person in project.manager_ids if person != member_id]
        if payload.manager:
            managers.append(member_id)
        if payload.reports_to and (
            payload.reports_to not in managers or payload.reports_to not in project.member_ids
        ):
            raise HTTPException(
                status_code=400, detail="Choose a manager who belongs to this project"
            )
        links = dict(project.reporting_lines)
        links.pop(str(member_id), None)
        if payload.reports_to:
            links[str(member_id)] = payload.reports_to
        for person in project.member_ids:
            seen, cursor = set(), person
            while str(cursor) in links:
                if cursor in seen:
                    raise HTTPException(
                        status_code=400, detail="Reporting relationships cannot contain a cycle"
                    )
                seen.add(cursor)
                cursor = links[str(cursor)]
        project.manager_ids, project.reporting_lines = managers, links
        project.lead_ids = [person for person in project.lead_ids if person != member_id]
        if payload.lead and member_id != project.owner_id:
            project.lead_ids.append(member_id)
        store.save_project(project)
        from ..workspace import audit

        audit(project.organization_id, fresh["id"], "access.member.updated", member_id)
        store.record(project_id, fresh, "Updated scoped roles and reporting relationships")
        return project

    return store.atomic(apply)


@router.post("/projects/{project_id}/access/enable")
def enable_scoped_access(project_id: UUID, user: dict[str, str] = Depends(current_user)):
    """Explicit legacy migration: delivery leads do not inherit people access."""

    def apply():
        fresh = fresh_actor(user)
        project = require_project_admin(project_id, fresh)
        project.access_policy = 2
        if not project.organization_id:
            organization = store.save_organization(
                Organization(
                    name=project.name,
                    owner_id=project.owner_id,
                    member_ids=list(project.member_ids),
                    admin_ids=[project.owner_id],
                )
            )
            project.organization_id = organization.id
        if project.owner_id not in project.manager_ids:
            project.manager_ids.append(project.owner_id)
        store.save_project(project)
        store.record(
            project_id, fresh, "Enabled scoped access; assign managers to grant people access"
        )
        return project

    return store.atomic(apply)


def organization_for(organization_id, user, admin=False):
    organization = store.get_organization(organization_id)
    actor = UUID(user["id"])
    if not organization or actor not in organization.member_ids:
        raise HTTPException(status_code=404, detail="Organization not found")
    if admin and actor not in organization.admin_ids:
        raise HTTPException(status_code=403, detail="Only an organization admin can do this")
    return organization


@router.get("/organizations/{organization_id}")
def organization_details(organization_id: UUID, user: dict[str, str] = Depends(current_user)):
    return organization_for(organization_id, user)


@router.put("/organizations/{organization_id}/members/{member_id}/role")
def organization_role(
    organization_id: UUID,
    member_id: UUID,
    payload: OrganizationRoleChange,
    user: dict[str, str] = Depends(current_user),
):
    def apply():
        fresh = fresh_actor(user)
        organization = organization_for(organization_id, fresh, admin=True)
        if member_id not in organization.member_ids:
            raise HTTPException(status_code=404, detail="Organization member not found")
        if member_id == organization.owner_id and not payload.admin:
            raise HTTPException(
                status_code=400, detail="The organization owner must remain an admin"
            )
        admins = [person for person in organization.admin_ids if person != member_id]
        if payload.admin:
            admins.append(member_id)
        organization.admin_ids = admins
        if payload.finance is not None:
            if (
                str(member_id) == fresh["id"]
                and payload.finance
                and member_id not in organization.finance_ids
            ):
                raise HTTPException(403, "Another admin must grant your finance role")
            organization.finance_ids = [
                person for person in organization.finance_ids if person != member_id
            ]
            if payload.finance:
                organization.finance_ids.append(member_id)
        from ..workspace import audit

        audit(organization.id, fresh["id"], "access.organization.updated", member_id)
        return store.save_organization(organization)

    return store.atomic(apply)


@router.post("/organizations/{organization_id}/transfer")
def transfer_organization(
    organization_id: UUID, payload: OwnershipTransfer, user: dict[str, str] = Depends(current_user)
):
    def apply():
        fresh = fresh_actor(user)
        organization = organization_for(organization_id, fresh, admin=True)
        if str(organization.owner_id) != fresh["id"]:
            raise HTTPException(
                status_code=403, detail="Only the organization owner can transfer ownership"
            )
        if not verify_password(payload.password, fresh["password_hash"]):
            ratelimit.failed_reauthentication(fresh["id"])
            raise HTTPException(status_code=403, detail="That password is not right")
        if (
            payload.member_id not in organization.member_ids
            or payload.member_id == organization.owner_id
        ):
            raise HTTPException(status_code=400, detail="Choose another organization member")
        organization.owner_id = payload.member_id
        from ..workspace import audit

        audit(organization.id, fresh["id"], "organization.transferred", payload.member_id)
        if payload.member_id not in organization.admin_ids:
            organization.admin_ids.append(payload.member_id)
        return store.save_organization(organization)

    return store.atomic(apply)
