-- One call = one PostgreSQL transaction. No cross-request BEGIN/COMMIT over HTTP.
CREATE FUNCTION rain_tree.api_dispatch(operation text, payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, rain_tree AS $body$
DECLARE
  actor uuid; team uuid; target uuid; result jsonb; found_team record;
  record_customer record; item jsonb; records jsonb; user_role text;
BEGIN
  IF operation = 'login' THEN
    INSERT INTO rain_tree.users(id,app_id,openid)
      VALUES((payload->>'userId')::uuid,payload->>'appId',payload->>'openid')
      ON CONFLICT(app_id,openid) DO UPDATE SET app_id=EXCLUDED.app_id RETURNING id INTO actor;
    INSERT INTO rain_tree.sessions(token_hash,user_id,expires_at)
      VALUES(payload->>'tokenHash',actor,now()+interval '7 days') RETURNING expires_at INTO record_customer;
    RETURN jsonb_build_object('userId',actor,'expiresAt',record_customer.expires_at);
  END IF;
  SELECT user_id INTO actor FROM rain_tree.sessions
    WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
  IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED'); END IF;
  IF operation='me' THEN RETURN jsonb_build_object('userId',actor); END IF;
  IF operation='logout' THEN
    UPDATE rain_tree.sessions SET revoked_at=now() WHERE token_hash=payload->>'tokenHash';
    RETURN jsonb_build_object('loggedOut',true);
  END IF;
  IF operation='listTeams' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO records FROM (
      SELECT t.id,t.name,m.role FROM rain_tree.teams t JOIN rain_tree.memberships m ON m.team_id=t.id
        WHERE m.user_id=actor AND m.status='active' ORDER BY t.created_at,t.id
    ) t;
    RETURN jsonb_build_object('teams',records);
  END IF;
  IF operation='createTeam' THEN
    INSERT INTO rain_tree.teams(id,name,creator_user_id,creation_key)
      VALUES((payload->>'id')::uuid,payload->>'name',actor,payload->>'creationKey')
      ON CONFLICT(creator_user_id,creation_key) DO NOTHING RETURNING id,name INTO found_team;
    IF found_team.id IS NULL THEN
      SELECT id,name INTO found_team FROM rain_tree.teams WHERE creator_user_id=actor AND creation_key=payload->>'creationKey';
      IF found_team.name<>payload->>'name' THEN RETURN jsonb_build_object('error','IDEMPOTENCY_CONFLICT'); END IF;
      RETURN jsonb_build_object('id',found_team.id,'name',found_team.name,'role','creator');
    END IF;
    INSERT INTO rain_tree.memberships(team_id,user_id,role) VALUES(found_team.id,actor,'creator');
    INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)
      VALUES((payload->>'auditId')::uuid,found_team.id,actor,'team:create',found_team.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
    RETURN jsonb_build_object('id',found_team.id,'name',found_team.name,'role','creator');
  END IF;
  team := (payload->>'teamId')::uuid;
  SELECT role INTO user_role FROM rain_tree.memberships
    WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
  IF user_role IS NULL OR user_role NOT IN ('creator','admin','member') THEN
    RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');
  END IF;
  IF operation='createCustomer' THEN
    target := (payload->>'id')::uuid;
    INSERT INTO rain_tree.customers(id,team_id,profile_enc,created_by) VALUES(target,team,payload->>'profileEnc',actor);
    FOR item IN SELECT value FROM jsonb_array_elements(payload->'documents') LOOP
      INSERT INTO rain_tree.documents(id,team_id,customer_id,type_code,number_enc,number_hmac,is_primary)
        VALUES((item->>'id')::uuid,team,target,item->>'typeCode',item->>'numberEnc',item->>'numberHash',(item->>'isPrimary')::boolean);
    END LOOP;
    INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)
      VALUES((payload->>'auditId')::uuid,team,actor,'customer:create',target,payload->>'auditEnc',(payload->>'requestId')::uuid);
    RETURN jsonb_build_object('id',target,'version',1);
  END IF;
  IF operation='listCustomers' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) INTO records FROM (
      SELECT id,profile_enc,created_at,version FROM rain_tree.customers WHERE team_id=team AND status='active'
        ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET (payload->>'offset')::integer
    ) t;
    RETURN jsonb_build_object('records',records);
  END IF;
  IF operation='getCustomer' THEN
    target := (payload->>'id')::uuid;
    SELECT profile_enc,version INTO record_customer FROM rain_tree.customers WHERE team_id=team AND id=target;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','CUSTOMER_NOT_FOUND'); END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) INTO records FROM (
      SELECT id,type_code,number_enc,is_primary,status FROM rain_tree.documents WHERE team_id=team AND customer_id=target ORDER BY created_at,id
    ) t;
    INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)
      VALUES((payload->>'auditId')::uuid,team,actor,'document:read',target,payload->>'auditEnc',(payload->>'requestId')::uuid);
    RETURN jsonb_build_object('profileEnc',record_customer.profile_enc,'version',record_customer.version,'documents',records);
  END IF;
  RETURN jsonb_build_object('error','INVALID_OPERATION');
EXCEPTION WHEN unique_violation THEN
  -- PL/pgSQL exception block rolls back all writes in this call before returning.
  IF operation='createCustomer' THEN RETURN jsonb_build_object('error','DOCUMENT_EXISTS'); END IF;
  RAISE;
END $body$;
REVOKE ALL ON FUNCTION rain_tree.api_dispatch(text,jsonb) FROM PUBLIC;
