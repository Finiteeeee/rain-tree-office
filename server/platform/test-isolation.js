function scopedSql(sql,schema='rain_tree'){
 if(!['rain_tree','rain_tree_test'].includes(schema))throw Error('Unsupported database namespace');
 return schema==='rain_tree'?sql:sql.replace(/\brain_tree\b/g,'rain_tree_test');
}
function validateIsolation(env){
 if(env.RAIN_TREE_MODE!=='test')return;
 if(env.CLOUDBASE_DB_SCHEMA!=='rain_tree_test'||env.ROSTER_STORAGE_PREFIX!=='rain-tree-test/roster/'||env.API_PREFIX!=='/rain-tree-api-test')throw Error('Test isolation configuration incomplete');
}
module.exports={scopedSql,validateIsolation};
