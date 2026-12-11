import { beforeEach, expect, test, vi } from "vitest";
import { attendanceApi } from "./api.js";
import { saveDraftEntries } from "./draft-save.js";
vi.mock("./api.js",()=>({attendanceApi:{saveSheet:vi.fn()}}));
beforeEach(()=>vi.clearAllMocks());
const request={siteId:"site",date:"2026-12-11",baseRevision:3,entries:Array.from({length:2001},(_,i)=>({employeeId:String(i),statusId:"present"}))};
test("large attendance drafts keep request bounds and use each acknowledged revision",async()=>{
  attendanceApi.saveSheet.mockResolvedValueOnce({data:{revision:4}}).mockResolvedValueOnce({data:{revision:5}}).mockResolvedValueOnce({data:{revision:6}});
  const acknowledged=vi.fn();expect(await saveDraftEntries(request,acknowledged)).toBe(6);
  expect(attendanceApi.saveSheet.mock.calls.map(([r])=>[r.entries.length,r.baseRevision])).toEqual([[1000,3],[1000,4],[1,5]]);
  expect(acknowledged.mock.calls.flatMap(([entries])=>entries)).toEqual(request.entries);
});
test("a failed later batch preserves the unacknowledged remainder for retry",async()=>{
  attendanceApi.saveSheet.mockResolvedValueOnce({data:{revision:4}}).mockRejectedValueOnce(new Error("Synthetic interruption"));
  const acknowledged=[];await expect(saveDraftEntries(request,batch=>acknowledged.push(...batch))).rejects.toThrow("Synthetic interruption");
  expect(acknowledged.length).toBe(1000);expect(attendanceApi.saveSheet).toHaveBeenCalledTimes(2);
  const remainder=request.entries.filter(e=>!acknowledged.some(a=>a.employeeId===e.employeeId));
  expect(remainder.length).toBe(1001);
});
