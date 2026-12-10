import { useState } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '../../ui/avatar';
import { Button } from '../../ui/button';
import {
  Store,
  Share2,
  CreditCard,
  Building,
  ExternalLink,
  Eye,
  X,
  Check,
  Ban,
  Clock,
  MapPin,
  AlertCircle
} from 'lucide-react';
import KycStatusBadge from './KycStatusBadge';

export default function KycReviewModal({
  reviewApp,
  onClose,
  adminNote,
  onAdminNoteChange,
  actionLoading,
  onStatusUpdate,
  formatDate
}) {
  const [previewImage, setPreviewImage] = useState(null);

  if (!reviewApp) return null;


  const docs = reviewApp?.documents || {};

  // 1. Normalized PAN
  const panNumber = docs.pan?.number || docs.panNumber;
  const panName = docs.pan?.nameOnDoc || docs.accountHolderName || docs.fullName || reviewApp?.user?.fullName || '—';
  const panImage = docs.pan?.image || docs.panDocUrl || docs.panImage;
  const panFileName = docs.pan?.fileName || docs.panDocName;
  const panStatus = docs.pan?.status || (panNumber ? 'Submitted' : null);

  // 2. Normalized Aadhaar
  const aadhaarNumber = docs.aadhaar?.number || docs.aadhaarNumber;
  const aadhaarName = docs.aadhaar?.nameOnDoc || docs.fullName || reviewApp?.user?.fullName || '—';
  const aadhaarImage = docs.aadhaar?.image || docs.aadhaarDocUrl || docs.aadhaarImage;
  const aadhaarFileName = docs.aadhaar?.fileName || docs.aadhaarDocName;
  const aadhaarStatus = docs.aadhaar?.status || (aadhaarNumber ? 'Submitted' : null);

  // 3. Normalized Bank
  const bankName = docs.bank?.bankName || docs.bankName;
  const accountNumber = docs.bank?.accountNumber || docs.accountNumber;
  const ifsc = docs.bank?.ifsc || docs.ifscCode;
  const beneficiaryName = docs.bank?.holderName || docs.accountHolderName || docs.fullName || reviewApp?.user?.fullName || '—';
  const upiId = docs.bank?.upiId || docs.upiId;

  // 4. Normalized Address & Demographics
  const hasAddressInfo = Boolean(docs.address || docs.city || docs.state || docs.pincode || docs.dob);

  // Status check for disabling actions when already in that state
  const currentStatus = String(reviewApp?.status || '').toUpperCase();
  const isApproved = currentStatus === 'APPROVED';
  const isRejected = currentStatus === 'REJECTED';
  const isUnderReview = currentStatus === 'UNDER_REVIEW';
  const isPending = currentStatus === 'PENDING' || (!isApproved && !isRejected && !isUnderReview);


  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
        <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-gray-100 p-6 space-y-6 animate-in fade-in zoom-in-95 duration-150">

          {/* Modal Header */}
          <div className="flex justify-between items-start border-b pb-4">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-gray-900">
                  Verify KYC Application
                </h3>
                <span className="text-xs uppercase px-2 py-0.5 rounded font-bold bg-pink-100 text-[#b7004d]">
                  {reviewApp.type}
                </span>
              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                Application ID: <span className="font-mono text-gray-700">#{reviewApp.id}</span> • Submitted {typeof formatDate === 'function' ? formatDate(reviewApp.createdAt) : (reviewApp.createdAt || 'Recently')}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-gray-400 hover:text-gray-700 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Applicant Profile Card */}
          <div className="bg-gray-50 rounded-xl p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Avatar className="h-11 w-11 bg-pink-100 text-[#b7004d] text-base font-bold">
                {reviewApp.user?.avatarUrl ? (
                  <AvatarImage src={reviewApp.user.avatarUrl} alt={reviewApp.user.fullName} />
                ) : (
                  <AvatarFallback>{(reviewApp.user?.fullName || 'U').charAt(0).toUpperCase()}</AvatarFallback>
                )}
              </Avatar>
              <div>
                <h4 className="font-bold text-gray-900 text-sm">{reviewApp.user?.fullName || 'Applicant'}</h4>
                <p className="text-xs text-gray-500">{reviewApp.user?.email}</p>
                <p className="text-xs text-gray-400">{reviewApp.user?.phone || 'No phone'}</p>
              </div>
            </div>
            <div>
              <KycStatusBadge status={reviewApp.status} />
            </div>
          </div>

          {/* Store / Business / Platform Details */}
          {reviewApp.documents && (
            <div className="space-y-4">

              {/* 1. Store or Social info */}
              <div className="border border-gray-100 rounded-xl p-4 space-y-2 bg-white">
                <h5 className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                  {reviewApp.type === 'dropshipper' ? <Store className="w-3.5 h-3.5 text-purple-600" /> : <Share2 className="w-3.5 h-3.5 text-indigo-600" />}
                  {reviewApp.type === 'dropshipper' ? 'Business & Store Details' : 'Social Platform & Reach'}
                </h5>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  {reviewApp.documents.businessName && (
                    <div>
                      <span className="text-gray-400 block">Business Name</span>
                      <span className="font-semibold text-gray-800">{reviewApp.documents.businessName}</span>
                    </div>
                  )}
                  {/* GSTIN Number agar available ho */}
                  {reviewApp.documents.gstin && (
                    <div>
                      <span className="text-gray-400 block">GSTIN Number</span>
                      <span className="font-mono font-bold text-gray-900 bg-gray-100 px-1.5 py-0.5 rounded">
                        {reviewApp.documents.gstin}
                      </span>
                    </div>
                  )}

                  {/* GST Certificate Photo / Link agar uploaded ho */}
                  {reviewApp.documents.gstCertificate && (
                    <div>
                      <span className="text-gray-400 block">GST Certificate</span>
                      <button
                        type="button"
                        onClick={() => setPreviewImage(reviewApp.documents.gstCertificate)}
                        className="text-[11px] text-[#b7004d] hover:underline flex items-center gap-1 font-semibold pt-0.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" /> View Certificate
                      </button>
                    </div>
                  )}

                  {reviewApp.documents.storeType && (
                    <div>
                      <span className="text-gray-400 block">Store Type</span>
                      <span className="font-semibold text-gray-800">{reviewApp.documents.storeType}</span>
                    </div>
                  )}
                  {reviewApp.documents.storeUrl && (
                    <div className="col-span-2">
                      <span className="text-gray-400 block">Website URL</span>
                      <a
                        href={reviewApp.documents.storeUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-[#b7004d] hover:underline flex items-center gap-1"
                      >
                        {reviewApp.documents.storeUrl} <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}
                  {reviewApp.documents.platform && (
                    <div>
                      <span className="text-gray-400 block">Platform</span>
                      <span className="font-semibold text-gray-800">{reviewApp.documents.platform} ({reviewApp.documents.handle})</span>
                    </div>
                  )}
                  {reviewApp.documents.followers && (
                    <div>
                      <span className="text-gray-400 block">Audience / Followers</span>
                      <span className="font-semibold text-gray-800">{reviewApp.documents.followers}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* 2. Identity Verification (PAN & Aadhaar) */}
              <div className="border border-gray-100 rounded-xl p-4 space-y-3 bg-white">
                <h5 className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5 text-blue-600" />
                  Identity Documents
                </h5>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">

                  {/* PAN Card */}

                  {panNumber ? (

                    <div className="bg-gray-50/70 p-3 rounded-lg border border-gray-100 space-y-2">
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-bold text-gray-700">PAN Card</span>
                        <span className="text-[10px] font-semibold bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded">

                          {panStatus || 'Submitted'}
                        </span>
                      </div>
                      <p className="text-xs font-mono font-bold text-gray-900 tracking-wider">
                        {panNumber}
                      </p>
                      <p className="text-[11px] text-gray-500">
                        Name on Card: <span className="font-medium text-gray-700">{panName}</span>
                      </p>
                      {panImage ? (
                        <button
                          type="button"
                          onClick={() => setPreviewImage(panImage)}

                          className="text-[11px] text-[#b7004d] hover:underline flex items-center gap-1 font-semibold pt-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" /> View PAN Photo
                        </button>
                      ) : panFileName ? (
                        <p className="text-[10px] text-gray-500 font-mono">File: {panFileName}</p>
                      ) : (
                        <span className="inline-block text-[10px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded font-medium">
                          Number Provided (No Photo Uploaded)
                        </span>
                      )}
                    </div>
                  ) : null}

                  {/* Aadhaar Card */}

                  {aadhaarNumber ? (

                    <div className="bg-gray-50/70 p-3 rounded-lg border border-gray-100 space-y-2">
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-bold text-gray-700">Aadhaar Card</span>
                        <span className="text-[10px] font-semibold bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded">

                          {aadhaarStatus || 'Submitted'}
                        </span>
                      </div>
                      <p className="text-xs font-mono font-bold text-gray-900 tracking-wider">
                        {aadhaarNumber}
                      </p>
                      <p className="text-[11px] text-gray-500">
                        Name on Card: <span className="font-medium text-gray-700">{aadhaarName}</span>
                      </p>
                      {aadhaarImage ? (
                        <button
                          type="button"
                          onClick={() => setPreviewImage(aadhaarImage)}

                          className="text-[11px] text-[#b7004d] hover:underline flex items-center gap-1 font-semibold pt-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" /> View Aadhaar Photo
                        </button>
                      ) : aadhaarFileName ? (
                        <p className="text-[10px] text-gray-500 font-mono">File: {aadhaarFileName}</p>
                      ) : (
                        <span className="inline-block text-[10px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded font-medium">
                          Number Provided (No Photo Uploaded)
                        </span>
                      )}
                    </div>
                  ) : null}

                  {!panNumber && !aadhaarNumber && (
                    <div className="col-span-2 text-center py-3 text-xs text-gray-400 italic">
                      No PAN or Aadhaar document details provided with this application.
                    </div>
                  )}

                </div>
              </div>

              {/* 3. Bank Account & Settlement Details */}

              {(bankName || accountNumber) && (

                <div className="border border-gray-100 rounded-xl p-4 space-y-2 bg-white">
                  <h5 className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                    <Building className="w-3.5 h-3.5 text-emerald-600" />
                    Payout Bank Account
                  </h5>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="text-gray-400 block">Bank Name</span>

                      <span className="font-semibold text-gray-800">{bankName || '—'}</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block">Account Number</span>
                      <span className="font-mono font-semibold text-gray-800">{accountNumber || '—'}</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block">IFSC Code</span>
                      <span className="font-mono font-semibold text-gray-800">{ifsc || '—'}</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block">Beneficiary Name</span>
                      <span className="font-semibold text-gray-800">{beneficiaryName || '—'}</span>
                    </div>
                    {upiId && (
                      <div className="col-span-2">
                        <span className="text-gray-400 block">UPI ID</span>
                        <span className="font-mono font-semibold text-indigo-700">{upiId}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 4. Address & Demographics */}
              {hasAddressInfo && (
                <div className="border border-gray-100 rounded-xl p-4 space-y-2 bg-white">
                  <h5 className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-rose-500" />
                    Applicant Address &amp; Demographics
                  </h5>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    {docs.dob && (
                      <div>
                        <span className="text-gray-400 block">Date of Birth</span>
                        <span className="font-medium text-gray-800">{docs.dob}</span>
                      </div>
                    )}
                    {(docs.city || docs.state) && (
                      <div>
                        <span className="text-gray-400 block">City &amp; State</span>
                        <span className="font-semibold text-gray-800">{docs.city ? `${docs.city}, ` : ''}{docs.state || '—'}</span>
                      </div>
                    )}
                    {docs.pincode && (
                      <div>
                        <span className="text-gray-400 block">PIN Code</span>
                        <span className="font-mono font-semibold text-gray-800">{docs.pincode}</span>
                      </div>
                    )}
                    {docs.address && (
                      <div className="col-span-2">
                        <span className="text-gray-400 block">Full Residential Address</span>
                        <span className="text-gray-700">{docs.address}</span>

                      </div>
                    )}
                  </div>
                </div>
              )}

            </div>
          )}

          {/* Admin Decision & Notes */}
          <div className="space-y-2 border-t pt-4">
            <label className="text-xs font-bold text-gray-700 block">
              Admin Verification Notes (Optional on Approve, Required on Reject):
            </label>
            <textarea
              rows={2}
              placeholder="e.g. Documents verified successfully / Rejection reason: PAN photo is blurred"
              value={adminNote}
              onChange={(e) => onAdminNoteChange(e.target.value)}
              className="w-full text-xs p-3 border border-gray-300 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-[#b7004d]"
            />
          </div>

          {/* Modal Actions */}
          <div className="flex flex-col-reverse sm:flex-row justify-between items-center gap-3 border-t pt-4">
            <Button
              variant="outline"
              size="sm"
              onClick={onClose}
              className="w-full sm:w-auto cursor-pointer"
            >
              Close
            </Button>

            <div className="flex flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
              {/* Mark as Pending */}
              <Button
                size="sm"
                variant="outline"
                disabled={actionLoading || isPending}
                onClick={() => onStatusUpdate('PENDING')}
                className={`text-xs flex-1 sm:flex-initial transition-all ${
                  isPending
                    ? 'opacity-40 cursor-not-allowed bg-gray-100 text-gray-400 border-gray-200 pointer-events-none'
                    : 'text-amber-700 border-amber-300 hover:bg-amber-50 cursor-pointer'
                }`}
                title={isPending ? 'Application is already Pending' : 'Mark status as Pending'}
              >
                <AlertCircle className="w-3.5 h-3.5 mr-1" />
                {isPending ? 'Pending' : 'Mark Pending'}
              </Button>

              {/* Mark Under Review */}
              <Button
                size="sm"
                variant="outline"
                disabled={actionLoading || isUnderReview}
                onClick={() => onStatusUpdate('UNDER_REVIEW')}
                className={`text-xs flex-1 sm:flex-initial transition-all ${
                  isUnderReview
                    ? 'opacity-40 cursor-not-allowed bg-gray-100 text-gray-400 border-gray-200 pointer-events-none'
                    : 'text-blue-700 border-blue-200 hover:bg-blue-50 cursor-pointer'
                }`}
                title={isUnderReview ? 'Application is already Under Review' : 'Mark status as Under Review'}
              >
                <Clock className="w-3.5 h-3.5 mr-1" />
                {isUnderReview ? 'Under Review' : 'Mark Under Review'}
              </Button>

              {/* Reject */}
              <Button
                size="sm"
                disabled={actionLoading || isRejected}
                onClick={() => onStatusUpdate('REJECTED')}
                className={`text-white text-xs flex-1 sm:flex-initial transition-all ${
                  isRejected
                    ? 'opacity-40 cursor-not-allowed bg-gray-300 hover:bg-gray-300 pointer-events-none text-gray-500'
                    : 'bg-red-600 hover:bg-red-700 cursor-pointer'
                }`}
                title={isRejected ? 'Application is already Rejected' : 'Reject this KYC Application'}
              >
                <Ban className="w-3.5 h-3.5 mr-1" />
                {isRejected ? 'Rejected' : 'Reject'}
              </Button>

              {/* Approve */}
              <Button
                size="sm"
                disabled={actionLoading || isApproved}
                onClick={() => onStatusUpdate('APPROVED')}
                className={`text-white text-xs flex-1 sm:flex-initial transition-all ${
                  isApproved
                    ? 'opacity-40 cursor-not-allowed bg-gray-300 hover:bg-gray-300 pointer-events-none text-gray-500'
                    : 'bg-emerald-600 hover:bg-emerald-700 cursor-pointer'
                }`}
                title={isApproved ? 'Application is already Approved' : 'Approve this KYC Application'}
              >
                <Check className="w-3.5 h-3.5 mr-1" />
                {isApproved ? 'Approved' : 'Approve KYC'}
              </Button>
            </div>
          </div>

        </div>
      </div>

      {/* Lightbox Image Preview */}
      {previewImage && (
        <div
          onClick={() => setPreviewImage(null)}
          className="fixed inset-0 z-60 bg-black/80 flex items-center justify-center p-4 cursor-pointer animate-in fade-in"
        >
          <div className="relative max-w-lg w-full bg-white rounded-xl overflow-hidden shadow-2xl p-2" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              className="absolute top-4 right-4 bg-black/60 text-white p-1 rounded-full hover:bg-black cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            <img src={previewImage} alt="Document Proof" className="w-full h-auto rounded-lg object-contain max-h-[80vh]" />
          </div>
        </div>
      )}
    </>
  );
}
