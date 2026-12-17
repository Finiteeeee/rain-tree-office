CREATE FUNCTION rain_tree.workbench(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE team uuid:=(payload->>'teamId')::uuid;result jsonb;actor uuid;
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED');END IF;
 PERFORM 1 FROM rain_tree.memberships WHERE user_id=actor AND team_id=team AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');END IF;
 IF payload->>'mode'='types' THEN
  SELECT COALESCE(jsonb_agg(type_code),'[]') INTO result FROM(SELECT DISTINCT type_code FROM rain_tree.documents WHERE team_id=team AND status='valid')d;
  RETURN jsonb_build_object('types',result);
 ELSIF payload->>'mode'='search' THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(c)),'[]') INTO result FROM(
   SELECT id,profile_enc,version,created_at FROM rain_tree.customers c WHERE team_id=team AND status='active'
   AND ((payload->>'afterId') IS NULL OR c.id>(payload->>'afterId')::uuid)
   AND (NOT(payload ? 'hashes') OR EXISTS(SELECT 1 FROM rain_tree.documents d WHERE d.team_id=team AND d.customer_id=c.id AND d.status='valid' AND d.number_hmac IN(SELECT jsonb_array_elements_text(payload->'hashes'))))
   ORDER BY id LIMIT 201)c;
  RETURN jsonb_build_object('records',result);
 ELSIF payload->>'mode'='history' THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]') INTO result FROM(
   SELECT u.id,u.status,u.version,u.created_at,u.updated_at,m.display_name AS uploader,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',f.id,'nameEnc',f.name_enc,'parsed',f.parsed_enc IS NOT NULL)ORDER BY f.source_index),'[]')FROM rain_tree.upload_files f WHERE f.task_id=u.id)AS files,
    r.id AS report_id,r.source_version AS report_version,r.reference_enc,r.summary,
    (SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('name',tr.name,'date',tr.departure_date)),'[]') FROM rain_tree.upload_sheet_trips st JOIN rain_tree.trips tr ON tr.id=st.trip_id AND tr.team_id=team WHERE st.task_id=u.id)AS trips,
    (SELECT COALESCE(jsonb_agg(s.number_hash),'[]')FROM rain_tree.dedup_saved s WHERE s.report_id=r.id)AS saved_hashes
   FROM rain_tree.upload_tasks u LEFT JOIN rain_tree.memberships m ON m.team_id=team AND m.user_id=u.created_by
   LEFT JOIN rain_tree.dedup_active a ON a.task_id=u.id LEFT JOIN rain_tree.dedup_reports r ON r.id=a.report_id AND r.status='ready'
   WHERE u.team_id=team ORDER BY u.created_at DESC,u.id DESC LIMIT 51 OFFSET (payload->>'offset')::integer)t;
  RETURN jsonb_build_object('tasks',result);
 END IF;
 RETURN jsonb_build_object('error','INVALID_TARGET');
END $body$;
REVOKE ALL ON FUNCTION rain_tree.workbench(jsonb)FROM PUBLIC;
