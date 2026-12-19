import cloudStorageRoutes from './cloud-storage.routes.js';
import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { requirePermission } from '../../shared/authorization/require-permission.js';
import { asyncHandler } from '../../shared/http/async-handler.js';
import { employeeSiteFilter } from '../workforce/workforce.authorization.js';
import { AREAS } from './cms.config.js';
import { metadataSchema,auditQuerySchema } from './cms.validation.js';
import * as service from './cms.service.js';
import * as repo from './cms.repository.js';
import { logoUpload, extractLogo, extractAppIcon } from './branding.upload.js';
import * as modules from '../../shared/modules/modules.service.js';
import { overview } from './overview.service.js';
import { requireStepUp } from '../../shared/authorization/require-step-up.js';
import { requirePasswordChanged } from '../../shared/authorization/require-password-changed.js';
import { getNavigation, getNavigationEditor, saveNavigation } from './navigation.service.js';
import { getPalette, getThemeEditor, savePalette } from './theme.service.js';
import { helpEditor, helpHistory, publishedHelp, saveHelp } from './help.service.js';
import { validateUuidParam } from '../../shared/http/validate-uuid-param.js';
import { saveDocumentTemplate, templateSettings } from './document-templates.service.js';
import { previewDocumentTemplate } from './document-template-preview.js';
import { organizationAdminRouter } from './organization-admin.js';
import { securityOverview } from './security-monitoring.js';
import { dataManagementRouter } from './data-management.js';
import { masterDataImportRouter } from './master-data-import.js';
const router = Router();
const reply = fn => asyncHandler(async(req,res)=>{res.set('Cache-Control','no-store');res.json({success:true,data:await fn(req)});});
// Only explicitly public plain-text content is returned, never configuration credentials.
router.get('/public-content',reply(()=>service.publicContent()));
// The company logo is public artwork, served only in its validated raster type.
router.get('/branding/logo',asyncHandler(async(req,res)=>{
  const logo=await service.activeLogo();
  res.set({'Cache-Control':'no-cache','ETag':`"${logo.etag}"`,'Content-Disposition':'inline; filename="company-logo"'});
  if(req.fresh) return res.status(304).end();
  res.type(logo.mimeType).send(logo.buffer);
}));
router.get('/branding/public',reply(()=>service.publicWebBranding()));
router.get('/branding/palette',reply(async()=> (await getPalette()).value));
router.get('/branding/manifest.webmanifest',asyncHandler(async(req,res)=>{
  const {body,etag}=await service.publicManifest();
  res.set({'Cache-Control':'no-cache','ETag':`"${etag}"`,'Content-Type':'application/manifest+json; charset=utf-8'});
  if(req.fresh) return res.status(304).end();
  res.send(body);
}));
router.get('/branding/app-icon/:size',asyncHandler(async(req,res)=>{
  const size=Number(req.params.size);
  const {buffer,etag}=await service.appIconVariant(size);
  res.set({'Cache-Control':'public, max-age=300','ETag':`"${etag}"`,'X-Content-Type-Options':'nosniff'});
  if(req.fresh) return res.status(304).end();
  res.type('image/png').send(buffer);
}));
router.use(authenticate);
// V2.1 Phase C: option lists, sites and units of measure.
router.use(requirePasswordChanged, organizationAdminRouter);
// V2.1 Phase E: Data Management Center, retention and legal holds.
router.use(requirePasswordChanged, dataManagementRouter);
// V2.1 Phase F: master-data imports (each kind checks its own permission).
router.use(requirePasswordChanged, masterDataImportRouter);
router.param('articleId', validateUuidParam('articleId'));
router.get('/branding/document-templates', requirePasswordChanged, requirePermission('cms.branding.manage'), reply(templateSettings));
router.put('/branding/document-templates/:type', requirePasswordChanged, requirePermission('cms.branding.manage'), requireStepUp(),
  reply(req=>saveDocumentTemplate(req.user,req.params.type,req.body)));
router.post('/branding/document-templates/:type/preview', requirePasswordChanged, requirePermission('cms.branding.manage'),
  asyncHandler(async (req, res) => {
    const buffer = await previewDocumentTemplate(req.params.type, req.body);
    res.set({ 'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'attachment; filename="template-preview.pdf"' });
    res.type('application/pdf').send(buffer);
  }));
router.get('/help/articles', requirePasswordChanged, reply(req=>publishedHelp(req.user,req.query)));
router.get('/help/editor', requirePasswordChanged, requirePermission('cms.content.manage'), reply(req=>helpEditor(req.user,req.query)));
router.get('/help/editor/:articleId', requirePasswordChanged, requirePermission('cms.content.manage'), reply(req=>helpHistory(req.user,req.params.articleId)));
router.post('/help/editor', requirePasswordChanged, requirePermission('cms.content.manage'), requireStepUp(), reply(req=>saveHelp(req.user,null,req.body)));
router.put('/help/editor/:articleId', requirePasswordChanged, requirePermission('cms.content.manage'), requireStepUp(), reply(req=>saveHelp(req.user,req.params.articleId,req.body)));
router.get('/branding/palette/editor', requirePasswordChanged, requirePermission('cms.branding.manage'), reply(getThemeEditor));
router.put('/branding/palette/editor', requirePasswordChanged, requirePermission('cms.branding.manage'), requireStepUp(), reply(req=>savePalette(req.user,req.body)));
router.get('/navigation', requirePasswordChanged, reply(getNavigation));
router.get('/navigation/editor', requirePasswordChanged, requirePermission('cms.content.manage'), reply(getNavigationEditor));
router.put('/navigation/editor', requirePasswordChanged, requirePermission('cms.content.manage'), requireStepUp(), reply(req=>saveNavigation(req.user,req.body)));
router.use('/cloud-storage',cloudStorageRoutes);
router.get('/',requirePermission(...AREAS.flatMap(a=>a.permissions)),reply(req=>AREAS.filter(a=>a.permissions.some(p=>req.user.permissions.has(p))).map(({id,label,group})=>({id,label,group}))));
router.get('/sites',requirePermission('departments.manage','positions.manage'),reply(req=>repo.sites(employeeSiteFilter(req.user))));
router.get('/permissions',requirePermission('cms.permissions.view','cms.permissions.manage'),reply(()=>repo.permissions()));
router.patch('/permissions/:code',requirePermission('cms.permissions.manage'),reply(req=>service.updatePermission(req.user,req.params.code,service.parse(metadataSchema,req.body))));
for (const category of ['branding','content']) router.get(`/settings/${category}`,requirePermission(`cms.${category}.manage`),reply(()=>service.listSettings(category)));
router.patch('/settings/:key',requirePermission('cms.branding.manage','cms.content.manage'),reply(req=>service.updateSetting(req.user,req.params.key,req.body)));
router.put('/branding/logo',requirePermission('cms.branding.manage'),logoUpload,reply(async req=>service.replaceLogo(req.user,req.body,await extractLogo(req))));
router.delete('/branding/logo',requirePermission('cms.branding.manage'),reply(req=>service.resetLogo(req.user,req.body)));
router.put('/branding/app-icon',requirePermission('cms.branding.manage'),logoUpload,reply(async req=>service.replaceAppIcon(req.user,req.body,await extractAppIcon(req))));
router.delete('/branding/app-icon',requirePermission('cms.branding.manage'),reply(req=>service.resetAppIcon(req.user,req.body)));
router.get('/integrations',requirePermission('cms.integrations.view','cms.integrations.manage'),reply(()=>service.integrations()));
router.get('/security-monitoring',requirePermission('cms.audit.view'),reply(req=>securityOverview(req.user)));
router.get('/audit',requirePermission('cms.audit.view'),reply(req=>service.audit(req.user,service.parse(auditQuerySchema,req.query))));
router.get('/system',requirePermission('cms.system.view'),reply(()=>service.systemInfo()));
router.get('/overview',requirePermission('cms.system.view'),reply(req=>overview(req.user)));
// Module Management: impact preview first, then an explicitly confirmed, audited, atomic change.
router.get('/modules',requirePermission('modules.view','modules.manage'),reply(req=>modules.adminOverview(req.user)));
router.post('/modules/plan',requirePermission('modules.manage'),reply(req=>modules.planChanges(req.user,modules.parse(modules.planSchema,req.body).changes)));
router.put('/modules/states',requirePermission('modules.manage'),requireStepUp(),reply(req=>modules.applyChanges(req.user,modules.parse(modules.applySchema,req.body))));
export default router;
