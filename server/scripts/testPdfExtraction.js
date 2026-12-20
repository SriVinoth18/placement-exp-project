import assert from 'node:assert/strict';
import dns from 'node:dns';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

import { connectDB } from '../config/db.js';
import Company from '../models/Company.js';
import Experience from '../models/Experience.js';
import {
  isTrustedCloudinaryUrl,
  resolveSafeLocalPdfPath,
} from '../services/pdfExtractor.js';
import { sanitizeText } from '../services/textSanitizer.js';
import {
  chunkSanitizedPages,
  processExperienceKnowledge,
} from '../services/knowledgeProcessor.js';

dns.setServers(['8.8.8.8', '8.8.4.4']);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

function runSyntheticTests() {
  const syntheticRaw = [
    'Student Name: Aarav Menon',
    'Reg No: 21BCE4812',
    'Email: aarav.menon21@college.edu',
    'Mobile: +91 9876543210',
    'LinkedIn: https://www.linkedin.com/in/aarav-menon-dev',
    'GitHub: https://github.com/aaravmenon',
    '',
    'Company: TCS',
    'Role: Systems Engineer | Package: 7.5 LPA (₹7,50,000 CTC)',
    '',
    'Round 1: Online Assessment',
    'Duration: 90 minutes. Coding problem with constraint 1 <= N <= 10^5 and time limit 2 seconds.',
    'Question 1: Find the longest subarray with sum divisible by K.',
    'Question 2: Explain ACID properties and normalization in DBMS.',
    '',
    'Round 2: Technical Interview',
    'Asked about OOP polymorphism, REST API status codes, and time complexity of QuickSort.',
    'Preparation tip: Practice DSA arrays, strings, and SQL joins thoroughly.',
  ].join('\n');

  const sanitized = sanitizeText(syntheticRaw);

  // Verify personal identifiers were redacted
  assert.ok(!sanitized.sanitizedText.includes('Aarav Menon'), 'Student name should be redacted');
  assert.ok(!sanitized.sanitizedText.includes('21BCE4812'), 'Registration number should be redacted');
  assert.ok(
    !sanitized.sanitizedText.includes('aarav.menon21@college.edu'),
    'Email should be redacted'
  );
  assert.ok(!sanitized.sanitizedText.includes('9876543210'), 'Phone number should be redacted');
  assert.ok(
    !sanitized.sanitizedText.includes('linkedin.com/in/aarav-menon-dev'),
    'LinkedIn profile URL should be redacted'
  );
  assert.ok(
    !sanitized.sanitizedText.includes('github.com/aaravmenon'),
    'GitHub profile URL should be redacted'
  );

  // Verify placement & numerical facts were preserved
  assert.ok(sanitized.sanitizedText.includes('TCS'), 'Company name should be preserved');
  assert.ok(sanitized.sanitizedText.includes('7.5 LPA'), 'Salary package should be preserved');
  assert.ok(sanitized.sanitizedText.includes('₹7,50,000'), 'CTC amount should be preserved');
  assert.ok(sanitized.sanitizedText.includes('90 minutes'), 'Exam duration should be preserved');
  assert.ok(
    sanitized.sanitizedText.includes('1 <= N <= 10^5'),
    'Coding constraint should be preserved'
  );
  assert.ok(
    sanitized.sanitizedText.includes('Round 1: Online Assessment'),
    'Round heading should be preserved'
  );
  assert.ok(
    sanitized.sanitizedText.includes('Find the longest subarray with sum divisible by K.'),
    'Interview question should be preserved'
  );

  // Verify chunking and metadata safety
  const longContinuation = Array.from(
    { length: 18 },
    (_, i) =>
      `Interview Question ${i + 1}: Explain JavaScript event loop, closures, and SQL indexing strategies in detail.`
  ).join('\n');

  const chunks = chunkSanitizedPages(
    [
      { pageNumber: 1, text: sanitized.sanitizedText },
      { pageNumber: 2, text: longContinuation },
    ],
    {
      companyId: 'comp_tcs_123',
      companyName: 'TCS',
      experienceId: 'exp_123',
      year: 2025,
      role: 'Systems Engineer',
    }
  );

  assert.ok(chunks.length >= 2, 'Should produce multiple chunks across pages');
  for (const chunk of chunks) {
    assert.equal(chunk.companyName, 'TCS');
    assert.equal(chunk.year, 2025);
    assert.equal(chunk.role, 'Systems Engineer');
    assert.ok(chunk.text.trim().length > 0, 'Chunks must not be empty');
    assert.equal(chunk.fileName, undefined, 'Personal filename must not appear in chunk metadata');
    assert.equal(chunk.cloudinaryUrl, undefined, 'URL must not appear in chunk metadata');
  }

  // Verify URL & path traversal safeguards
  assert.equal(isTrustedCloudinaryUrl('https://evil.example.com/file.pdf'), false);
  assert.equal(isTrustedCloudinaryUrl('http://res.cloudinary.com/demo/raw/upload/a.pdf'), false);
  assert.equal(resolveSafeLocalPdfPath('/uploads/../../server/.env'), null);

  console.log('Synthetic sanitization & chunking tests: Passed');
}

async function findTargetExperience() {
  const tcsCompany = await Company.findOne({ name: /tcs/i }).select('_id name').lean();
  if (tcsCompany) {
    const tcsExp = await Experience.findOne({ company: tcsCompany._id })
      .select('_id company year role cloudinaryUrl pdfUrl')
      .lean();
    if (tcsExp) {
      return { company: tcsCompany, experience: tcsExp };
    }
  }

  const anyExp = await Experience.findOne({
    $or: [
      { cloudinaryUrl: { $exists: true, $ne: '' } },
      { pdfUrl: { $exists: true, $ne: '' } },
    ],
  })
    .select('_id company year role cloudinaryUrl pdfUrl')
    .lean();

  if (!anyExp) {
    return null;
  }

  const company = await Company.findById(anyExp.company).select('_id name').lean();
  return { company, experience: anyExp };
}

async function runLivePdfTest() {
  runSyntheticTests();

  let dbConnected = false;
  try {
    await connectDB();
    dbConnected = true;
    console.log('MongoDB connection: Successful');

    const target = await findTargetExperience();
    if (!target || !target.experience) {
      console.log('PDF retrieval: Failed');
      console.log('Processing status: Failed (No experience PDF records found in database)');
      process.exitCode = 1;
      return;
    }

    const companyName = target.company?.name || 'Unknown Company';
    console.log(`Company: ${companyName}`);

    const result = await processExperienceKnowledge(target.experience, target.company);

    if (!result.success) {
      const retrievalOk = result.pageCount > 0 || result.status === 'OCR_REQUIRED' || result.status === 'PASSWORD_PROTECTED' || result.status === 'CORRUPTED_PDF';
      console.log(`PDF retrieval: ${retrievalOk ? 'Successful' : 'Failed'}`);
      console.log(`PDF extraction: ${result.status}`);
      console.log(`Pages detected: ${result.pageCount}`);
      console.log(`Extracted character count: ${result.extractedCharCount}`);
      console.log('Sanitization completed: No');
      console.log('Knowledge chunks generated: 0');
      console.log(`Processing status: ${result.status} (${result.error || 'Extraction unsuccessful'})`);
      process.exitCode = 1;
      return;
    }

    console.log('PDF retrieval: Successful');
    console.log('PDF extraction: Successful');
    console.log(`Pages detected: ${result.pageCount}`);
    console.log(`Extracted character count: ${result.extractedCharCount}`);
    console.log('Sanitization completed: Yes');
    console.log(`Knowledge chunks generated: ${result.chunks.length}`);
    if (result.sanitization?.needsReview) {
      console.log(
        `Sanitization review flags: ${result.sanitization.reviewFlags.map((f) => `${f.type}(p.${f.pageNumber})`).join(', ')}`
      );
    }
    console.log('Processing status: Success');
  } catch (err) {
    if (!dbConnected) {
      console.log('MongoDB connection: Failed');
    } else {
      console.log('PDF retrieval: Failed');
    }
    console.log(`Processing status: Failed (${err?.code || 'ERROR'}: ${err?.message || 'Unexpected failure'})`);
    process.exitCode = 1;
  } finally {
    if (dbConnected) {
      await mongoose.disconnect();
    }
  }
}

runLivePdfTest();
