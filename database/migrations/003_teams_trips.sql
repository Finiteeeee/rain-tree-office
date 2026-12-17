ALTER TABLE rain_tree.teams ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE rain_tree.memberships ADD COLUMN display_name text NOT NULL DEFAULT '';
CREATE TABLE rain_tree.invitations (
  id uuid PRIMARY KEY, team_id uuid NOT NULL REFERENCES rain_tree.teams(id), token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES rain_tree.users(id), created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, max_uses integer NOT NULL CHECK(max_uses>0),
  used_count integer NOT NULL DEFAULT 0 CHECK(used_count>=0 AND used_count<=max_uses), revoked_at timestamptz
);
CREATE INDEX ON rain_tree.invitations(team_id,created_at DESC);
CREATE TABLE rain_tree.trips (
  id uuid PRIMARY KEY, team_id uuid NOT NULL REFERENCES rain_tree.teams(id), name text NOT NULL,
  normalized_name text NOT NULL, departure_date date NOT NULL, version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(team_id,normalized_name,departure_date), UNIQUE(team_id,id)
);
CREATE INDEX ON rain_tree.trips(team_id,departure_date DESC,id);
REVOKE ALL ON rain_tree.invitations,rain_tree.trips FROM PUBLIC;

CREATE FUNCTION rain_tree.team_dispatch(operation text,payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid; team uuid; target uuid; actor_role text; target_role text;
  member_status text; inactive_at timestamptz; team_record record; invitation record;
  trip_record record; records jsonb; result jsonb; changed boolean := false;
BEGIN
  SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash'
    AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
  IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED'); END IF;

  IF operation IN ('invitationInfo','joinTeam') THEN
    SELECT * INTO invitation FROM rain_tree.invitations WHERE token_hash=payload->>'inviteHash';
    IF NOT FOUND THEN RETURN jsonb_build_object('error','INVITE_INVALID'); END IF;
    team := invitation.team_id;
  ELSE team := (payload->>'teamId')::uuid; END IF;
  -- Team mutations serialize on one row; authorization is checked after taking it.
  IF operation IN ('joinTeam','changeRole','removeMember','leaveTeam','transferCreator','createInvite','revokeInvite','setDisplayName') THEN
    SELECT * INTO team_record FROM rain_tree.teams WHERE id=team FOR UPDATE;
  ELSE SELECT * INTO team_record FROM rain_tree.teams WHERE id=team FOR SHARE; END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED'); END IF;

  IF operation IN ('invitationInfo','joinTeam') THEN
    SELECT * INTO invitation FROM rain_tree.invitations WHERE token_hash=payload->>'inviteHash' FOR UPDATE;
    SELECT status,removed_at INTO member_status,inactive_at FROM rain_tree.memberships WHERE team_id=team AND user_id=actor;
    IF member_status='active' THEN
      RETURN jsonb_build_object('teamId',team,'teamName',team_record.name,'alreadyJoined',true);
    END IF;
    IF invitation.revoked_at IS NOT NULL OR invitation.expires_at<=now() OR invitation.used_count>=invitation.max_uses THEN
      RETURN jsonb_build_object('error','INVITE_UNAVAILABLE');
    END IF;
    IF inactive_at IS NOT NULL AND invitation.created_at<=inactive_at THEN RETURN jsonb_build_object('error','NEW_INVITE_REQUIRED'); END IF;
    IF operation='invitationInfo' THEN RETURN jsonb_build_object('teamId',team,'teamName',team_record.name,'expiresAt',invitation.expires_at,'alreadyJoined',false); END IF;
    INSERT INTO rain_tree.memberships(team_id,user_id,role,status,display_name)
      VALUES(team,actor,'member','active',payload->>'displayName')
      ON CONFLICT(team_id,user_id) DO UPDATE SET role='member',status='active',display_name=EXCLUDED.display_name,joined_at=now(),removed_at=NULL;
    UPDATE rain_tree.invitations SET used_count=used_count+1 WHERE id=invitation.id;
    UPDATE rain_tree.teams SET version=version+1 WHERE id=team;
    INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)
      VALUES((payload->>'auditId')::uuid,team,actor,'member:join',actor,payload->>'auditEnc',(payload->>'requestId')::uuid);
    RETURN jsonb_build_object('teamId',team,'teamName',team_record.name,'alreadyJoined',false);
  END IF;

  SELECT role INTO actor_role FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
  IF actor_role IS NULL THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED'); END IF;
  IF operation='getTeam' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(m)),'[]'::jsonb) INTO records FROM (
      SELECT user_id AS "userId",display_name AS "displayName",role,(user_id=actor) AS "isSelf"
      FROM rain_tree.memberships WHERE team_id=team AND status='active' ORDER BY joined_at,user_id
    ) m;
    RETURN jsonb_build_object('id',team,'name',team_record.name,'version',team_record.version,'role',actor_role,'members',records);
  END IF;
  IF operation IN ('createInvite','listInvites','revokeInvite','verifyInviteCode') AND actor_role NOT IN ('creator','admin') THEN
    RETURN jsonb_build_object('error','ADMIN_REQUIRED');
  END IF;
  IF operation='listInvites' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(i)),'[]'::jsonb) INTO records FROM (
      SELECT id,expires_at AS "expiresAt",max_uses AS "maxUses",used_count AS "usedCount",revoked_at AS "revokedAt",created_at AS "createdAt"
      FROM rain_tree.invitations WHERE team_id=team ORDER BY created_at DESC,id DESC LIMIT 50
    ) i;
    RETURN jsonb_build_object('invitations',records);
  END IF;
  IF operation='createInvite' THEN
    INSERT INTO rain_tree.invitations(id,team_id,token_hash,created_by,expires_at,max_uses)
      VALUES((payload->>'id')::uuid,team,payload->>'inviteHash',actor,now()+make_interval(hours=>(payload->>'hours')::integer),(payload->>'maxUses')::integer)
      RETURNING id,expires_at,max_uses INTO invitation;
    result := jsonb_build_object('id',invitation.id,'expiresAt',invitation.expires_at,'maxUses',invitation.max_uses);
  ELSIF operation IN ('revokeInvite','verifyInviteCode') THEN
    SELECT * INTO invitation FROM rain_tree.invitations WHERE team_id=team AND id=(payload->>'id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','INVITE_INVALID'); END IF;
    IF operation='verifyInviteCode' THEN
      IF invitation.token_hash<>payload->>'inviteHash' OR invitation.revoked_at IS NOT NULL OR invitation.expires_at<=now() OR invitation.used_count>=invitation.max_uses THEN RETURN jsonb_build_object('error','INVITE_UNAVAILABLE'); END IF;
      RETURN jsonb_build_object('valid',true);
    END IF;
    IF invitation.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('revoked',true); END IF;
    UPDATE rain_tree.invitations SET revoked_at=now() WHERE id=invitation.id;
    result := jsonb_build_object('revoked',true);
  ELSIF operation='setDisplayName' THEN
    IF team_record.version<>(payload->>'expectedVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
    UPDATE rain_tree.memberships SET display_name=payload->>'displayName' WHERE team_id=team AND user_id=actor;
    UPDATE rain_tree.teams SET version=version+1 WHERE id=team;
    result := jsonb_build_object('updated',true);
  ELSIF operation IN ('changeRole','removeMember','leaveTeam','transferCreator') THEN
    IF team_record.version<>(payload->>'expectedVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
    target := CASE WHEN operation='leaveTeam' THEN actor ELSE (payload->>'userId')::uuid END;
    SELECT role INTO target_role FROM rain_tree.memberships WHERE team_id=team AND user_id=target AND status='active' FOR UPDATE;
    IF target_role IS NULL THEN RETURN jsonb_build_object('error','MEMBER_NOT_FOUND'); END IF;
    IF operation IN ('changeRole','transferCreator') AND actor_role<>'creator' THEN RETURN jsonb_build_object('error','CREATOR_REQUIRED'); END IF;
    IF operation='changeRole' THEN
      IF target_role='creator' THEN RETURN jsonb_build_object('error','CREATOR_PROTECTED'); END IF;
      IF payload->>'role' NOT IN ('admin','member') THEN RETURN jsonb_build_object('error','INVALID_ROLE'); END IF;
      UPDATE rain_tree.memberships SET role=payload->>'role' WHERE team_id=team AND user_id=target;
    ELSIF operation='transferCreator' THEN
      IF target=actor THEN RETURN jsonb_build_object('error','INVALID_TARGET'); END IF;
      UPDATE rain_tree.memberships SET role='admin' WHERE team_id=team AND user_id=actor;
      UPDATE rain_tree.memberships SET role='creator' WHERE team_id=team AND user_id=target;
      UPDATE rain_tree.teams SET creator_user_id=target WHERE id=team;
    ELSE
      IF target_role='creator' THEN RETURN jsonb_build_object('error','CREATOR_PROTECTED'); END IF;
      IF operation='removeMember' AND (actor_role NOT IN ('creator','admin') OR (target_role='admin' AND actor_role<>'creator')) THEN RETURN jsonb_build_object('error','ADMIN_REQUIRED'); END IF;
      IF operation='removeMember' AND target=actor THEN RETURN jsonb_build_object('error','USE_LEAVE'); END IF;
      UPDATE rain_tree.memberships SET status=CASE WHEN operation='leaveTeam' THEN 'left' ELSE 'removed' END,removed_at=now() WHERE team_id=team AND user_id=target;
    END IF;
    UPDATE rain_tree.teams SET version=version+1 WHERE id=team;
    result := jsonb_build_object('updated',true);
  ELSIF operation='listTrips' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) INTO records FROM (
      SELECT id,name,departure_date::text AS "departureDate",version FROM rain_tree.trips WHERE team_id=team ORDER BY departure_date DESC,id LIMIT 51 OFFSET (payload->>'offset')::integer
    ) t;
    RETURN jsonb_build_object('records',records);
  ELSIF operation='getTrip' THEN
    SELECT id,name,departure_date::text AS "departureDate",version INTO trip_record FROM rain_tree.trips WHERE team_id=team AND id=(payload->>'id')::uuid;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','TRIP_NOT_FOUND'); END IF;
    RETURN to_jsonb(trip_record);
  ELSIF operation='createTrip' THEN
    INSERT INTO rain_tree.trips(id,team_id,name,normalized_name,departure_date)
      VALUES((payload->>'id')::uuid,team,payload->>'name',payload->>'normalizedName',(payload->>'departureDate')::date)
      ON CONFLICT(team_id,normalized_name,departure_date) DO NOTHING RETURNING id,name,departure_date::text AS "departureDate",version INTO trip_record;
    IF trip_record.id IS NULL THEN
      SELECT id,name,departure_date::text AS "departureDate",version INTO trip_record FROM rain_tree.trips WHERE team_id=team AND normalized_name=payload->>'normalizedName' AND departure_date=(payload->>'departureDate')::date;
      RETURN to_jsonb(trip_record)||jsonb_build_object('existing',true);
    END IF;
    result := to_jsonb(trip_record)||jsonb_build_object('existing',false);
  ELSIF operation='updateTrip' THEN
    UPDATE rain_tree.trips SET name=payload->>'name',normalized_name=payload->>'normalizedName',departure_date=(payload->>'departureDate')::date,version=version+1
      WHERE team_id=team AND id=(payload->>'id')::uuid AND version=(payload->>'expectedVersion')::integer
      RETURNING id,name,departure_date::text AS "departureDate",version INTO trip_record;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
    result := to_jsonb(trip_record);
  ELSE RETURN jsonb_build_object('error','INVALID_OPERATION'); END IF;
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id,retention_class)
    VALUES((payload->>'auditId')::uuid,team,actor,CASE operation
      WHEN 'createInvite' THEN 'invite:create' WHEN 'revokeInvite' THEN 'invite:revoke'
      WHEN 'changeRole' THEN 'member:role' WHEN 'removeMember' THEN 'member:remove' WHEN 'leaveTeam' THEN 'member:leave'
      WHEN 'transferCreator' THEN 'creator:transfer' WHEN 'setDisplayName' THEN 'member:label'
      WHEN 'createTrip' THEN 'trip:create' WHEN 'updateTrip' THEN 'trip:update' END,
      coalesce((payload->>'id')::uuid,(payload->>'userId')::uuid,actor),payload->>'auditEnc',(payload->>'requestId')::uuid,
      CASE WHEN operation='transferCreator' THEN 'critical' ELSE 'ordinary' END);
  RETURN result;
EXCEPTION WHEN unique_violation THEN
  IF operation IN ('createTrip','updateTrip') THEN RETURN jsonb_build_object('error','TRIP_EXISTS'); END IF;
  RAISE;
END $body$;
REVOKE ALL ON FUNCTION rain_tree.team_dispatch(text,jsonb) FROM PUBLIC;
